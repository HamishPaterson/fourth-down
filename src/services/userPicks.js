// Your picks: the signed-in user's winner for each game, saved in Supabase (supabase/fan_picks.sql)
// and locked by the database when the week's first game kicks off. Graded on the Results page against Fourth Down's pick
// and the bookmakers' favourite, on the same games only.
import { getAuthClient } from "./supabaseAuth.js";
import { seasonYearOf } from "./seasonWeeks.js";

const code = (value) => String(value || "").toUpperCase();
export const pickKey = (season, week, away, home) => `${season}:${week}:${code(away)}@${code(home)}`;

// The table isn't there until the owner runs the SQL; the feature then stays hidden.
const notSetUp = (error) => /42P01|PGRST205|does not exist|schema cache/i.test(`${error?.code || ""} ${error?.message || ""}`);

export async function loadMyPicks(season, client = getAuthClient()) {
  const { data, error } = await client.from("fan_picks")
    .select("season,week,away_code,home_code,pick,kickoff,picked_at,locked_at").eq("season", season);
  if (error) {
    // Before the owner re-runs fan_picks.sql there's no locked_at column: load picks without locks.
    // (Checked first: a missing column also says "does not exist".)
    if (/locked_at/i.test(error.message || "")) {
      const retry = await client.from("fan_picks").select("season,week,away_code,home_code,pick,kickoff,picked_at").eq("season", season);
      if (retry.error) throw new Error("Your picks couldn't be loaded");
      return { available: true, picks: picksFrom(retry.data), locked: new Set() };
    }
    if (notSetUp(error)) return { available: false, picks: new Map(), locked: new Set() };
    throw new Error("Your picks couldn't be loaded");
  }
  return { available: true, picks: picksFrom(data),
    locked: new Set((data || []).filter((row) => row.locked_at).map((row) => pickKey(row.season, row.week, row.away_code, row.home_code))) };
}

const picksFrom = (rows) => new Map((rows || []).map((row) =>
  [pickKey(row.season, row.week, row.away_code, row.home_code), code(row.pick)]));

// "Lock picks now": locks every pick you've made for the week's games that haven't started.
// The database then refuses any change or clearing of those picks.
export async function lockMyPicks({ season, week }, client = getAuthClient(), now = new Date()) {
  const { data, error } = await client.from("fan_picks").update({ locked_at: now.toISOString() })
    .eq("season", season).eq("week", week).is("locked_at", null).gt("kickoff", now.toISOString())
    .select("season,week,away_code,home_code");
  if (error) {
    if (/locked_at/i.test(error.message || "")) throw new Error("Locking isn't switched on yet");
    throw new Error(/kickoff|picks are locked/i.test(error.message || "") ? WEEK_LOCKED : "Your picks couldn't be locked");
  }
  return new Set((data || []).map((row) => pickKey(row.season, row.week, row.away_code, row.home_code)));
}

// pick: a team code, or null to clear the choice. kickoff: the week's first kickoff, when the whole
// week locks; the database refuses changes after it.
export const WEEK_LOCKED = "This week's picks are locked";
export async function saveMyPick({ season, week, awayCode, homeCode, pick, kickoff }, client = getAuthClient(), now = new Date()) {
  if (!(Date.parse(kickoff) > now.getTime())) throw new Error(WEEK_LOCKED);
  const keys = { season, week, away_code: code(awayCode), home_code: code(homeCode) };
  if (!pick) {
    const { error } = await client.from("fan_picks").delete().match(keys);
    if (error) throw new Error("Your pick couldn't be cleared");
    return;
  }
  if (![keys.away_code, keys.home_code].includes(code(pick))) throw new Error("Pick one of the two teams");
  // The kickoff sent here is replaced by the database with the week's first saved kickoff.
  const { error } = await client.from("fan_picks").upsert({ ...keys, pick: code(pick), kickoff },
    { onConflict: "user_id,season,week,away_code,home_code" });
  if (error) {
    if (/locked this pick/i.test(error.message || "")) throw new Error("You locked this pick");
    throw new Error(/kickoff|picks are locked/i.test(error.message || "") ? WEEK_LOCKED : "Your pick couldn't be saved");
  }
}

// Picks started in Week 13; from then every game counts, unpicked ones as the home team.
export const FIRST_PICKS_WEEK = 13;

// Your record next to Fourth Down's and the bookmakers' on exactly the games you picked.
// rows: Results rows ({ season, week, awayCode, homeCode, actualWinner, fourthDownPick, oddsPick }).
export function compareMyPicks(rows, picks) {
  const tally = () => ({ correct: 0, total: 0 });
  const you = tally(), model = tally(), bookies = tally();
  const games = [];
  // From Week 13 (the first week of picks), a game you didn't pick counts as the home team (the
  // same rule as the leaderboard, supabase/leaderboard.sql).
  for (const row of rows || []) {
    const season = Number(row.season) || seasonYearOf(row.kickoff);
    const chosen = picks?.get(pickKey(season, row.week, row.awayCode, row.homeCode));
    const defaulted = !chosen && Number(row.week) >= FIRST_PICKS_WEEK ? code(row.homeCode) || null : null;
    const mine = chosen || defaulted;
    const winner = code(row.actualWinner);
    if (!mine || !winner || winner === "TIE") continue;
    const add = (target, choice) => { if (!choice) return null; target.total += 1; const right = code(choice) === winner; if (right) target.correct += 1; return right; };
    games.push({ week: Number(row.week), awayCode: row.awayCode, homeCode: row.homeCode, winner, pick: mine, defaulted: Boolean(defaulted),
      you: add(you, mine), model: add(model, row.fourthDownPick), bookies: add(bookies, row.oddsPick) });
  }
  const finish = (record) => ({ ...record, percentage: record.total ? (record.correct / record.total) * 100 : null });
  return { you: finish(you), model: finish(model), bookies: finish(bookies), games };
}

// My Picks tab: one game per matchup (a game can have more than one saved snapshot), earliest kickoff first.
export function weekGames(snapshots, week) {
  const games = new Map();
  for (const row of snapshots || []) {
    if (Number(row.week) !== Number(week) || !row.awayCode || !row.homeCode || !Number.isFinite(Date.parse(row.kickoff))) continue;
    const key = `${code(row.awayCode)}@${code(row.homeCode)}`;
    const current = games.get(key);
    if (!current || Date.parse(row.kickoff) < Date.parse(current.kickoff)) {
      games.set(key, { season: Number(row.season), week: Number(row.week), awayCode: code(row.awayCode),
        homeCode: code(row.homeCode), kickoff: row.kickoff });
    }
  }
  return [...games.values()].sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
}
