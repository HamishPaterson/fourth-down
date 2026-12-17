// A week's saved predictions for the Predictions page, read one game at a time.
//
// Each saved row is over half a megabyte, and the database stops any single read after a few
// seconds. Asking for all 16 games at once passed that limit whenever the database was also busy
// saving, and the page showed no picks (16 and 17 Dec 2026). So: a tiny read lists the games, then
// each game is its own short read, a few at a time, and one that times out is tried again.
const TABLE = "prediction_snapshots";
const AT_ONCE = 4;
const ATTEMPTS = 3;
const RETRY_PAUSE_MS = 400;
// A game that hasn't changed since this server last read it is reused, so one saved pick costs one
// game's read, not the whole week's. Keyed by when the row last changed, as weekVersion is.
const KEPT_ROWS = 40;
const KEPT_MS = 30 * 60 * 1000;

// data_quality also holds a second copy of the snapshot's own dataQuality (quality), about half of
// the row. databaseToSnapshot falls back to the snapshot's copy, so it isn't asked for.
const WEEK_ROW_COLUMNS = [
  "id", "season", "week", "game_key", "kickoff", "away_code", "home_code", "fourth_down_pick",
  "predicted_away_score", "predicted_home_score", "away_win_probability", "home_win_probability",
  "market_pick", "market_away_score", "market_home_score", "market_total", "market_spread",
  "confidence_score", "confidence_label", "model_version", "active_layers", "frozen_at",
  "actual_away_score", "actual_home_score", "actual_winner", "fourth_down_correct", "market_correct",
  "graded_at", "created_at", "updated_at", "stored_snapshot:data_quality->snapshot",
].join(",");

const pauseFor = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const timedOut = (error) => error?.code === "57014" || /timeout|timed out|fetch failed/i.test(error?.message || "");

// Runs one read, again if the database ran out of time. Any other error is reported at once.
export async function readWithRetry(read, { pause = pauseFor, attempts = ATTEMPTS } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const { data, error } = await read();
    if (!error) return data;
    if (attempt >= attempts || !timedOut(error)) throw Object.assign(new Error(error.message), { ledgerReadFailed: true });
    await pause(RETRY_PAUSE_MS * attempt);
  }
}

export function createWeekRowReader({ now = Date.now, pause = pauseFor } = {}) {
  const kept = new Map();
  const versionOf = (row) => (row?.updated_at ? `${row.updated_at}|${row.graded_at || ""}` : null);

  return async function readWeekRows(supabase, season, week) {
    const games = await readWithRetry(() => supabase.from(TABLE).select("id,updated_at,graded_at")
      .eq("season", season).eq("week", week).order("kickoff", { ascending: true }), { pause });
    const rows = new Array(games?.length || 0);
    await eachAtOnce([...rows.keys()], async (index) => {
      const game = games[index], version = versionOf(game), copy = kept.get(game.id);
      // Kept as text, so nothing done to one reader's copy can reach the next.
      if (version && copy?.version === version && now() - copy.at < KEPT_MS) { rows[index] = JSON.parse(copy.text); return; }
      const readRow = (columns) => readWithRetry(() => supabase.from(TABLE).select(columns).eq("id", game.id).maybeSingle(), { pause });
      let row = await readRow(WEEK_ROW_COLUMNS);
      if (row?.stored_snapshot?.dataQuality) {
        const { stored_snapshot: snapshot, ...columns } = row;
        row = { ...columns, data_quality: { snapshot } };
      } else if (row) {
        row = await readRow("*"); // saved in an older shape: read it whole
      }
      if (!row) return; // removed since the list was read
      kept.delete(game.id);
      if (versionOf(row)) kept.set(game.id, { version: versionOf(row), at: now(), text: JSON.stringify(row) });
      while (kept.size > KEPT_ROWS) kept.delete(kept.keys().next().value);
      rows[index] = row;
    });
    return rows.filter(Boolean);
  };
}

export const readWeekRows = createWeekRowReader();

const versionsOf = (games) => JSON.stringify((games || []).map((game) => [game.id, game.updated_at ?? null, game.graded_at ?? null]).sort());
const ROUNDS = 4;

// The server's own jobs (refresh, Multi, grading) read whole saved rows through here, one game at a
// time and always from the database. filter picks the games: (query) => query.eq("season", 2026)...
// One big read saw every game at the same instant, and the lock relies on that, so the list is read
// again at the end: any game saved meanwhile is read again, until nothing changed while reading. A
// week that won't settle, or a game that can't be read, fails the whole read; never a partial week.
export async function readStoredRows(client, filter, { columns = "*", pause = pauseFor } = {}) {
  const list = () => readWithRetry(() => filter(client.from(TABLE).select("id,updated_at,graded_at")), { pause });
  let games = await list() || [], rows = new Map();
  for (let round = 0; round < ROUNDS; round += 1) {
    const waiting = games.filter((game) => rows.get(game.id)?.version !== versionsOf([game]));
    await eachAtOnce(waiting, async (game) => {
      const row = await readWithRetry(() => client.from(TABLE).select(columns).eq("id", game.id).maybeSingle(), { pause });
      rows.set(game.id, { version: versionsOf([game]), row });
    });
    const after = await list() || [];
    if (versionsOf(after) === versionsOf(games)) {
      const read = games.map((game) => rows.get(game.id).row);
      if (read.every(Boolean)) return read;
      rows = new Map();
    }
    games = after;
  }
  throw Object.assign(new Error("Saved predictions kept changing while being read"), { ledgerReadFailed: true });
}

// A few columns for the whole season, one week per read. Picking bets out of every saved row of a
// season in one read took 5 seconds by Week 15, and it grows every week.
export async function readSeasonByWeek(client, season, columns, { pause = pauseFor } = {}) {
  const games = await readWithRetry(() => client.from(TABLE).select("week").eq("season", season), { pause });
  const weeks = [...new Set((games || []).map((game) => game.week))].sort((a, b) => a - b);
  const byWeek = new Map();
  await eachAtOnce(weeks, async (week) => {
    byWeek.set(week, await readWithRetry(() => client.from(TABLE).select(columns).eq("season", season).eq("week", week), { pause }));
  });
  return weeks.flatMap((week) => byWeek.get(week) || []);
}

async function eachAtOnce(items, work) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}
