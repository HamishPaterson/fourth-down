// Leaderboard (supabase/leaderboard.sql): approved users with a nickname, ranked by winners picked
// right. From Week 13, unpicked games count as the home team (scored in the database).
import { getAuthClient } from "./supabaseAuth.js";

const notSetUp = (error) => /42P01|42883|PGRST202|PGRST205|does not exist|schema cache|Could not find the function/i
  .test(`${error?.code || ""} ${error?.message || ""}`);

// Same rule as the database: 2-20 characters, starting with a letter or number; letters, numbers,
// spaces and _ . ' - only.
export function checkNickname(value) {
  const name = String(value || "").trim().replace(/\s+/g, " ");
  if (name.length < 2) return { ok: false, error: "At least 2 characters" };
  if (name.length > 20) return { ok: false, error: "20 characters at most" };
  if (!/^[A-Za-z0-9][A-Za-z0-9 _.'-]*$/.test(name)) return { ok: false, error: "Letters, numbers, spaces and _ . ' - only" };
  return { ok: true, name };
}

export async function loadNickname(client = getAuthClient()) {
  const { data, error } = await client.from("player_names").select("nickname").maybeSingle();
  if (error) {
    if (notSetUp(error)) return { available: false, nickname: null };
    throw new Error("Your nickname couldn't be loaded");
  }
  return { available: true, nickname: data?.nickname || null };
}

export async function saveNickname(value, client = getAuthClient()) {
  const checked = checkNickname(value);
  if (!checked.ok) throw new Error(checked.error);
  const { data: auth } = await client.auth.getUser();
  const { data, error } = await client.from("player_names")
    .upsert({ user_id: auth?.user?.id, nickname: checked.name }, { onConflict: "user_id" }).select("nickname").single();
  if (error) {
    if (/23505|duplicate|unique/i.test(`${error.code} ${error.message}`)) throw new Error("That nickname is taken");
    throw new Error("Your nickname couldn't be saved");
  }
  return data.nickname;
}

// Leaves the leaderboard; your picks are kept.
export async function removeNickname(client = getAuthClient()) {
  const { data: auth } = await client.auth.getUser();
  const { error } = await client.from("player_names").delete().eq("user_id", auth?.user?.id);
  if (error) throw new Error("Your nickname couldn't be removed");
}

// week: a week number, or "all" for the season. Returns { available, players, benchmarks }.
export async function loadLeaderboard({ season, week = "all" }, client = getAuthClient()) {
  const { data, error } = await client.rpc("fourth_down_leaderboard", { p_season: season, p_week: week === "all" ? null : Number(week) });
  if (error) {
    if (notSetUp(error)) return { available: false, players: [], benchmarks: [] };
    throw new Error("The leaderboard couldn't be loaded");
  }
  const rows = (data || []).map((row) => ({ ...row, correct: Number(row.correct) || 0, picked: Number(row.picked) || 0 }));
  return { available: true, players: rows.filter((row) => row.kind === "player"), benchmarks: rows.filter((row) => row.kind !== "player") };
}

export const percentRight = (row) => (row.picked ? Math.round((row.correct / row.picked) * 100) : null);

// Another player's picks for a week. You see them once your own picks for that week are locked,
// or once the week has locked (canView); until then they come back hidden. Unlocked picks of theirs
// show with locked: false. Once the week locks, an unpicked game shows as the home team (defaulted).
export async function loadPlayerPicks({ nickname, season, week }, client = getAuthClient()) {
  const { data, error } = await client.rpc("fourth_down_player_picks", { p_nickname: nickname, p_season: season, p_week: Number(week) });
  if (error) {
    if (notSetUp(error)) return { available: false, games: [] };
    throw new Error("Their picks couldn't be loaded");
  }
  const rows = data || [];
  return { available: true, canView: rows.length ? rows.every((row) => row.can_view) : false,
    games: rows.map((row) => ({ awayCode: row.away_code, homeCode: row.home_code, kickoff: row.kickoff,
      pick: row.pick || null, hidden: Boolean(row.hidden), locked: Boolean(row.locked), defaulted: Boolean(row.defaulted),
      winner: row.actual_winner || null })) };
}
