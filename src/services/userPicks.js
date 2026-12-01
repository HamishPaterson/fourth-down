// Your picks: the signed-in user's winner for each game, saved in Supabase (supabase/fan_picks.sql)
// and locked at kickoff by the database. Graded on the Results page against Fourth Down's pick
// and the bookmakers' favourite, on the same games only.
import { getAuthClient } from "./supabaseAuth.js";

const code = (value) => String(value || "").toUpperCase();
export const pickKey = (season, week, away, home) => `${season}:${week}:${code(away)}@${code(home)}`;

// The table isn't there until the owner runs the SQL; the feature then stays hidden.
const notSetUp = (error) => /42P01|PGRST205|does not exist|schema cache/i.test(`${error?.code || ""} ${error?.message || ""}`);

export async function loadMyPicks(season, client = getAuthClient()) {
  const { data, error } = await client.from("fan_picks")
    .select("season,week,away_code,home_code,pick,kickoff,picked_at").eq("season", season);
  if (error) {
    if (notSetUp(error)) return { available: false, picks: new Map() };
    throw new Error("Your picks couldn't be loaded");
  }
  return { available: true, picks: new Map((data || []).map((row) =>
    [pickKey(row.season, row.week, row.away_code, row.home_code), code(row.pick)])) };
}

// pick: a team code, or null to clear the choice. The database refuses changes after kickoff.
export async function saveMyPick({ season, week, awayCode, homeCode, pick, kickoff }, client = getAuthClient(), now = new Date()) {
  if (!(Date.parse(kickoff) > now.getTime())) throw new Error("Picks lock at kickoff");
  const keys = { season, week, away_code: code(awayCode), home_code: code(homeCode) };
  if (!pick) {
    const { error } = await client.from("fan_picks").delete().match(keys);
    if (error) throw new Error("Your pick couldn't be cleared");
    return;
  }
  if (![keys.away_code, keys.home_code].includes(code(pick))) throw new Error("Pick one of the two teams");
  // The kickoff sent here is replaced by the database with the saved prediction's kickoff.
  const { error } = await client.from("fan_picks").upsert({ ...keys, pick: code(pick), kickoff },
    { onConflict: "user_id,season,week,away_code,home_code" });
  if (error) throw new Error(/kickoff/i.test(error.message || "") ? "Picks lock at kickoff" : "Your pick couldn't be saved");
}

// Your record next to Fourth Down's and the bookmakers' on exactly the games you picked.
// rows: Results rows ({ season, week, awayCode, homeCode, actualWinner, fourthDownPick, oddsPick }).
export function compareMyPicks(rows, picks) {
  const tally = () => ({ correct: 0, total: 0 });
  const you = tally(), model = tally(), bookies = tally();
  const games = [];
  for (const row of rows || []) {
    const mine = picks?.get(pickKey(Number(row.season) || new Date(row.kickoff).getUTCFullYear(), row.week, row.awayCode, row.homeCode));
    const winner = code(row.actualWinner);
    if (!mine || !winner || winner === "TIE") continue;
    const add = (target, choice) => { if (!choice) return null; target.total += 1; const right = code(choice) === winner; if (right) target.correct += 1; return right; };
    games.push({ week: Number(row.week), awayCode: row.awayCode, homeCode: row.homeCode, winner, pick: mine,
      you: add(you, mine), model: add(model, row.fourthDownPick), bookies: add(bookies, row.oddsPick) });
  }
  const finish = (record) => ({ ...record, percentage: record.total ? (record.correct / record.total) * 100 : null });
  return { you: finish(you), model: finish(model), bookies: finish(bookies), games };
}
