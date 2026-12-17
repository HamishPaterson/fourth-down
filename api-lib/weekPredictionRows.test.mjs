import test from "node:test";
import assert from "node:assert/strict";
import { createWeekRowReader, readSeasonByWeek, readStoredRows, readWithRetry } from "./weekPredictionRows.js";
import { databaseToSnapshot, snapshotToDatabase } from "../api/nfl/game-stats.js";

const TIMEOUT = { code: "57014", message: "canceling statement due to statement timeout" };
const games = (count) => Array.from({ length: count }, (_, i) => ({
  created_at: "2026-12-15T00:00:00Z",
  ...snapshotToDatabase({ season: 2026, week: 15, awayCode: "SF", homeCode: `H${i}`, gameKey: `g${i}`, kickoff: "2026-12-20T18:00:00Z",
    fourthDownPick: "SF", confidenceLabel: "High", fourthDownAwayWinProbability: 0.88, fourthDownHomeWinProbability: 0.12,
    dataQuality: { weather: { tempF: 50 } }, predictionPayload: { home: { score: 12 } }, bestBets: { assessed: 3 } }, i + 1),
  updated_at: "2026-12-16T00:00:00+00:00",
}));

// Like the real table: a list of the week's games, or one game by id. fail(id) may return an error.
function database(rows, fail = () => null) {
  const log = { lists: 0, games: [], most: 0, columns: new Set() };
  let open = 0;
  return { log, from() {
    let columns, id;
    const query = {
      select(value) { columns = value; return query; }, order() { return query; },
      eq(key, value) { if (key === "id") id = value; return query; },
      then(resolve, reject) {
        log.lists += 1;
        const error = fail("list");
        return Promise.resolve({ data: error ? null : rows.map((r) => ({ id: r.id, updated_at: r.updated_at, graded_at: r.graded_at })), error }).then(resolve, reject);
      },
      async maybeSingle() {
        log.games.push(id); log.columns.add(columns); open += 1; log.most = Math.max(log.most, open);
        await new Promise((resolve) => { setImmediate(resolve); });
        open -= 1;
        const error = fail(id), row = rows.find((r) => r.id === id);
        return { data: error || !row ? null : { ...row, data_quality: undefined, stored_snapshot: row.data_quality.snapshot }, error };
      },
    };
    return query;
  } };
}
const pause = async () => {};

test("a week is read one game at a time, a few at once, in order, and shows exactly the saved picks", async () => {
  const rows = games(16), db = database(rows);
  const read = await createWeekRowReader({ pause })(db, 2026, 15);
  assert.equal(db.log.games.length, 16);
  assert.ok(db.log.most <= 4, `at most 4 at once, saw ${db.log.most}`);
  assert.deepEqual(read.map(databaseToSnapshot), rows.map(databaseToSnapshot));
  const [columns] = db.log.columns;
  assert.ok(!/(^|,)(\*|data_quality)(,|$)/.test(columns), "never the whole data_quality column");
});

test("one changed pick costs one game's read, and always shows the new pick", async () => {
  const rows = games(16), db = database(rows), read = createWeekRowReader({ pause });
  const first = await read(db, 2026, 15);
  first[0].data_quality.snapshot.bestBets.assessed = 99; // a reader's own changes stay its own
  db.log.games.length = 0;
  rows[3] = { ...rows[3], fourth_down_pick: "H3", updated_at: "2026-12-17T00:00:00+00:00" };
  rows[5] = { ...rows[5], actual_winner: "SF", graded_at: "2026-12-21T00:00:00+00:00" };
  const second = await read(db, 2026, 15);
  assert.deepEqual([...db.log.games].sort((a, b) => a - b), [4, 6]);
  assert.equal(second[3].fourth_down_pick, "H3");
  assert.equal(second[5].actual_winner, "SF");
  assert.equal(second[0].data_quality.snapshot.bestBets.assessed, 3);
});

test("a game that times out is read again; the others aren't", async () => {
  let failures = 2;
  const db = database(games(16), (id) => (id === 7 && failures-- > 0 ? TIMEOUT : null));
  assert.equal((await createWeekRowReader({ pause })(db, 2026, 15)).length, 16);
  assert.equal(db.log.games.filter((id) => id === 7).length, 3);
  assert.equal(db.log.games.length, 18);
});

test("a game that keeps failing fails the read, never a week with a game missing", async () => {
  const db = database(games(16), (id) => (id === 7 ? TIMEOUT : null));
  await assert.rejects(createWeekRowReader({ pause })(db, 2026, 15), (error) => error.ledgerReadFailed === true);
});

test("only a timeout is tried again", async () => {
  let reads = 0;
  await assert.rejects(readWithRetry(async () => { reads += 1; return { data: null, error: { code: "42501", message: "permission denied" } }; }, { pause }));
  assert.equal(reads, 1);
});

test("a kept game without a change time is never reused", async () => {
  const rows = games(1).map((row) => ({ ...row, updated_at: null })), db = database(rows), read = createWeekRowReader({ pause });
  await read(db, 2026, 15); await read(db, 2026, 15);
  assert.equal(db.log.games.length, 2);
});

test("a row saved in an older shape is read whole, so no detail is lost", async () => {
  const rows = games(1).map((row) => ({ ...row, data_quality: { quality: { weather: { tempF: 41 } } } }));
  const db = { from: () => { let columns; const query = {
    select(value) { columns = value; return query; }, order() { return query; }, eq() { return query; },
    then: (resolve) => Promise.resolve({ data: rows, error: null }).then(resolve),
    maybeSingle: async () => ({ data: columns === "*" ? rows[0] : { ...rows[0], data_quality: undefined, stored_snapshot: null }, error: null }),
  }; return query; } };
  const read = await createWeekRowReader({ pause })(db, 2026, 3);
  assert.deepEqual(databaseToSnapshot(read[0]).dataQuality, { weather: { tempF: 41 } });
});

// For the server's own jobs: whole rows, with a hook before each game's read.
function jobDatabase(rows, { before = () => {}, fail = () => null } = {}) {
  const log = { games: [], lists: 0 };
  return { log, from: () => { const filters = []; let id; const query = {
    select() { return query; }, eq(key, value) { if (key === "id") id = value; else filters.push([key, value]); return query; },
    then(resolve, reject) { log.lists += 1; const error = fail("list");
      return Promise.resolve({ data: error ? null : structuredClone(rows.filter((r) => filters.every(([k, v]) => r[k] === v))), error }).then(resolve, reject); },
    async maybeSingle() { log.games.push(id); before(id, log); const error = fail(id);
      return { data: error ? null : structuredClone(rows.find((r) => r.id === id) || null), error }; },
  }; return query; } };
}
const week15 = (query) => query.eq("season", 2026).eq("week", 15);

test("a job gets exactly the saved rows of its own games, always from the database", async () => {
  const rows = [...games(16), { ...games(1)[0], id: 99, week: 14 }], db = jobDatabase(rows);
  assert.deepEqual(await readStoredRows(db, week15, { pause }), rows.slice(0, 16));
  await readStoredRows(db, week15, { pause });
  assert.equal(db.log.games.length, 32, "nothing is kept between jobs");
});

test("a pick saved while a job is reading is read again, so old and new are never mixed", async () => {
  const rows = games(16);
  let saved = false;
  const db = jobDatabase(rows, { before: (id, log) => {
    if (saved || log.games.length < 12) return;
    saved = true; // a whole-week replacement lands after most games were read
    rows.forEach((row) => { row.model_version = "new"; row.updated_at = "2026-12-17T00:00:00+00:00"; });
  } });
  const read = await readStoredRows(db, week15, { pause });
  assert.deepEqual([...new Set(read.map((row) => row.model_version))], ["new"]);
  assert.deepEqual(read, rows);
});

test("a game added or removed while a job is reading is never missed or left half read", async () => {
  const rows = games(16), extra = { ...games(1)[0], id: 50, home_code: "NEW" };
  let changed = false;
  const db = jobDatabase(rows, { before: () => { if (!changed) { changed = true; rows.pop(); rows.push(extra); } } });
  assert.deepEqual(await readStoredRows(db, week15, { pause }), rows);
});

test("a job rides out a timeout, and stops rather than work from part of a week", async () => {
  let failures = 2;
  const busy = jobDatabase(games(16), { fail: (id) => (id === 7 && failures-- > 0 ? TIMEOUT : null) });
  assert.equal((await readStoredRows(busy, week15, { pause })).length, 16);
  await assert.rejects(readStoredRows(jobDatabase(games(16), { fail: (id) => (id === 7 ? TIMEOUT : null) }), week15, { pause }));
  let version = 0;
  const restless = games(2);
  await assert.rejects(readStoredRows(jobDatabase(restless, { before: () => { restless[0].updated_at = `v${version++}`; } }), week15, { pause }), /kept changing/);
  assert.deepEqual(await readStoredRows(jobDatabase([]), week15, { pause }), []);
});

test("the season is read a week at a time, with every game of every week", async () => {
  const rows = [3, 1, 2].flatMap((week) => games(16).map((row) => ({ ...row, id: week * 100 + row.id, week })));
  let failed = false;
  const db = jobDatabase(rows, { fail: () => { if (failed) return null; failed = true; return TIMEOUT; } });
  const read = await readSeasonByWeek(db, 2026, "week,kickoff", { pause });
  assert.equal(read.length, 48);
  assert.deepEqual(new Set(read.map((row) => row.id)), new Set(rows.map((row) => row.id)));
  assert.equal(db.log.lists, 5, "one small list (asked twice after a timeout), then one read per week");
});
