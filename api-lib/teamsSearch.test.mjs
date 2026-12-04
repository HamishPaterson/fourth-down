import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildSearchIndex, handleSearchIndex } from "./searchIndex.js";
import { searchEverything, normaliseSearch, MAX_PLAYER_RESULTS } from "../src/services/searchIndex.js";
import { glanceGames } from "../src/services/glanceGames.js";

const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

test("the search list has every team with its head coach and stadium", () => {
  const index = buildSearchIndex({});
  assert.equal(index.teams.length, 32);
  const rams = index.teams.find((team) => team.code === "LAR");
  assert.deepEqual(rams, { code: "LAR", name: "Los Angeles Rams", coach: "Sean McVay", stadium: "SoFi Stadium" });
});

test("only players on a team's official roster are listed", () => {
  const index = buildSearchIndex({
    a: { full_name: "Nobody Free-Agent", team: null, position: "WR" },
    b: { full_name: "Not A Team", team: "XYZ", position: "WR" },
  });
  assert.equal(index.players.length, 0);
});

test("if the player list is down, teams, coaches and stadiums still search", async () => {
  const response = res();
  await handleSearchIndex(response, async () => { throw new Error("Sleeper down"); });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.teams.length, 32);
  assert.equal(response.body.playersUnavailable, true);
});

const index = {
  teams: buildSearchIndex({}).teams,
  players: [
    { id: "1", name: "Patrick Mahomes", team: "KC", position: "QB", number: 15 },
    { id: "2", name: "Puka Nacua", team: "LAR", position: "WR", number: 12 },
    { id: "3", name: "Matthew Stafford", team: "LAR", position: "QB", number: 9 },
  ],
};

test("search finds teams, coaches, stadiums and players", () => {
  assert.deepEqual(searchEverything(index, "rams").teams.map((t) => t.code), ["LAR"]);
  assert.deepEqual(searchEverything(index, "mcvay").coaches.map((t) => t.code), ["LAR"]);
  assert.deepEqual(searchEverything(index, "sofi").stadiums, [{ name: "SoFi Stadium", teams: ["LAC", "LAR"] }]);
  assert.deepEqual(searchEverything(index, "mahomes").players.map((p) => p.name), ["Patrick Mahomes"]);
  assert.deepEqual(searchEverything(index, "kc").teams.map((t) => t.code), ["KC"]);
});

test("search ignores case, accents, punctuation and word order", () => {
  assert.equal(normaliseSearch("  O'CONNELL  "), "o connell");
  assert.deepEqual(searchEverything(index, "o'connell").coaches.map((t) => t.code), ["MIN"]);
  assert.deepEqual(searchEverything(index, "nacua puka").players.map((p) => p.id), ["2"]);
  assert.deepEqual(searchEverything(index, "x").players, [], "one letter waits for more");
});

test("long player lists are capped with a count of the rest", () => {
  const many = { teams: [], players: Array.from({ length: MAX_PLAYER_RESULTS + 5 }, (_, i) => ({ id: String(i), name: `Smith ${i}`, team: "KC" })) };
  const found = searchEverything(many, "smith");
  assert.equal(found.players.length, MAX_PLAYER_RESULTS);
  assert.equal(found.morePlayers, 5);
});

test("the Teams page searches the server's list, never an outside service", () => {
  const client = readFileSync(new URL("../src/services/searchIndex.js", import.meta.url), "utf8");
  assert.match(client, /\/api\/nfl\/sleeper-players\?search=index/);
  assert.doesNotMatch(client, /sleeper\.app/);
});

test("each At a glance pill opens exactly the games it counts", () => {
  const rows = [
    { id: 1, fourthDownPick: "LAR", oddsPick: "KC", fourthDownAwayScore: 23, fourthDownHomeScore: 24 },
    { id: 2, fourthDownPick: "BUF", oddsPick: "BUF", fourthDownAwayScore: 30, fourthDownHomeScore: 17 },
    { id: 3, fourthDownPick: null, oddsPick: "DAL", fourthDownAwayScore: null, fourthDownHomeScore: null },
    { id: 4, fourthDownPick: "SEA", oddsPick: "SEA", actualWinner: "SEA", actualAwayScore: 10, actualHomeScore: 20, fourthDownAwayScore: 14, fourthDownHomeScore: 24 },
  ];
  const ids = (key) => glanceGames(rows, key).map((row) => row.id);
  assert.deepEqual(ids("differ"), [1]);
  assert.deepEqual(ids("agree"), [2, 4]);
  assert.deepEqual(ids("close"), [1], "a game with no pick of ours is never counted");
  assert.deepEqual(ids("to-play"), [1, 2, 3]);
});
