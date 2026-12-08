import test from "node:test";
import assert from "node:assert/strict";
import { createServerCache } from "./serverCache.js";
import { applyEspnInjuries, ESPN_INJURIES_URL, loadEspnInjuries, nameKey, parseEspnInjuries } from "./espnInjuries.js";
import { loadSleeperPlayers } from "./sleeperPlayers.js";

const item = (first, last, team, status, date, espnId = null) => ({
  status, date,
  details: { returnDate: null },
  athlete: { firstName: first, lastName: last, displayName: `${first} ${last}`, team: { abbreviation: team },
    links: espnId ? [{ href: `https://www.espn.com/nfl/player/_/id/${espnId}/x` }] : [] },
});
const report = (items) => ({
  injuries: [{ id: "1", displayName: "Team", injuries: items },
    ...Array.from({ length: 31 }, (_, i) => ({ id: String(i + 2), displayName: `T${i}`, injuries: [] }))],
});
const at = (iso) => Date.parse(iso);

test("ESPN's report is read into one entry per listed player with a known status", () => {
  const entries = parseEspnInjuries(report([
    item("Brock", "Purdy", "SF", "Out", "2026-11-28T20:00Z", "4361741"),
    item("Terry", "McLaurin", "WSH", "Questionable", "2026-11-28T20:00Z"),
    item("Some", "One", "KC", "Day-To-Day", "2026-11-28T20:00Z"),
  ]));
  assert.deepEqual(entries.map((e) => [e.team, e.name, e.status, e.espnId]), [
    ["SF", "brockpurdy", "Out", "4361741"],
    ["WAS", "terrymclaurin", "Questionable", null],
  ]);
  assert.throws(() => parseEspnInjuries({ injuries: [] }), /incomplete/);
});

test("names match across suffixes, accents and punctuation", () => {
  assert.equal(nameKey("Jimmy", "Horn Jr."), nameKey("Jimmy Horn"));
  assert.equal(nameKey("Lil'Jordan", "Humphrey"), "liljordanhumphrey");
  assert.equal(nameKey("José", "Ramírez III"), "joseramirez");
});

test("a Friday Out that Sleeper hasn't picked up is applied", () => {
  const players = { "10": { first_name: "Brock", last_name: "Purdy", team: "SF", injury_status: null, news_updated: at("2026-11-26T00:00Z") } };
  const entries = parseEspnInjuries(report([item("Brock", "Purdy", "SF", "Out", "2026-11-28T20:00Z")]));
  const out = applyEspnInjuries(players, entries);
  assert.equal(out["10"].injury_status, "Out");
  assert.equal(out["10"].injury_source, "espn");
  assert.equal(players["10"].injury_status, null, "the cached Sleeper list is not changed");
});

test("ESPN clears a stale Out once the player is back on the report as Active", () => {
  const players = { "1": { first_name: "Jake", last_name: "Browning", team: "LAC", injury_status: "Out", news_updated: at("2026-12-06T00:00Z") } };
  const out = applyEspnInjuries(players, parseEspnInjuries(report([item("Jake", "Browning", "LAC", "Active", "2026-12-07T16:28Z")])));
  assert.equal(out["1"].injury_status, null);
});

test("Sleeper's newer news wins over an older ESPN entry", () => {
  const players = { "1": { first_name: "A", last_name: "Player", team: "KC", injury_status: "Questionable", news_updated: at("2026-12-05T00:00Z") } };
  const out = applyEspnInjuries(players, parseEspnInjuries(report([item("A", "Player", "KC", "Out", "2026-12-04T00:00Z")])));
  assert.equal(out["1"], players["1"]);
});

test("an older ESPN status still fills in when Sleeper lists nothing", () => {
  const players = { "1": { first_name: "A", last_name: "Player", team: "KC", injury_status: null, news_updated: at("2026-12-05T00:00Z") } };
  const out = applyEspnInjuries(players, parseEspnInjuries(report([item("A", "Player", "KC", "Doubtful", "2026-12-04T00:00Z")])));
  assert.equal(out["1"].injury_status, "Doubtful");
});

test("matching needs the same team, and the ESPN id wins over the name", () => {
  const players = {
    "1": { first_name: "Mike", last_name: "Williams", team: "NYJ", injury_status: null },
    "2": { first_name: "Mike", last_name: "Williams", team: "LAC", injury_status: null, espn_id: 777 },
  };
  const entries = parseEspnInjuries(report([item("Michael", "Williams", "LAC", "Out", "2026-12-04T00:00Z", "777")]));
  const out = applyEspnInjuries(players, entries);
  assert.equal(out["1"], players["1"]);
  assert.equal(out["2"].injury_status, "Out");
});

test("two listed players with one name on one team are left to Sleeper", () => {
  const players = { "1": { first_name: "Sam", last_name: "Smith", team: "KC", injury_status: null } };
  const out = applyEspnInjuries(players, parseEspnInjuries(report([
    item("Sam", "Smith", "KC", "Out", "2026-12-04T00:00Z"), item("Sam", "Smith", "KC", "Active", "2026-12-04T00:00Z")])));
  assert.equal(out["1"], players["1"]);
});

test("the report is downloaded once per 30 minutes and a failure isn't kept", async () => {
  const cache = createServerCache();
  const urls = [];
  let n = 0;
  const fetchImpl = async (url) => {
    urls.push(url);
    return ++n === 1 ? new Response("down", { status: 503 })
      : new Response(JSON.stringify(report([item("A", "B", "KC", "Out", "2026-12-04T00:00Z")])), { status: 200 });
  };
  await assert.rejects(loadEspnInjuries({ fetchImpl, cache }), /HTTP 503/);
  const first = await loadEspnInjuries({ fetchImpl, cache });
  const second = await loadEspnInjuries({ fetchImpl, cache });
  assert.equal(first.entries.length, 1);
  assert.deepEqual(second, first);
  assert.deepEqual(urls, [ESPN_INJURIES_URL, ESPN_INJURIES_URL]);
});

test("the Sleeper list carries ESPN's status, and falls back to Sleeper if ESPN is down", async () => {
  const sleeper = { "1": { first_name: "Brock", last_name: "Purdy", full_name: "Brock Purdy", team: "SF", injury_status: null } };
  const fetchImpl = async () => new Response(JSON.stringify(sleeper), { status: 200 });
  const withEspn = await loadSleeperPlayers({ fetchImpl, cache: createServerCache(),
    injuries: async () => ({ entries: parseEspnInjuries(report([item("Brock", "Purdy", "SF", "Out", "2026-11-28T20:00Z")])), fetchedAt: "x" }) });
  assert.equal(withEspn.players["1"].injury_status, "Out");
  assert.equal(withEspn.injuriesFetchedAt, "x");
  const warn = console.warn; console.warn = () => {};
  try {
    const down = await loadSleeperPlayers({ fetchImpl, cache: createServerCache(), injuries: async () => { throw new Error("ESPN down"); } });
    assert.equal(down.players["1"].injury_status, null);
    assert.equal(down.injuriesFetchedAt, null);
  } finally { console.warn = warn; }
});
