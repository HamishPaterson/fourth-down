import assert from "node:assert/strict";
import { test } from "node:test";
import { currentStatus, teamNewsChanges, teamNewsSentence } from "../src/services/teamNewsChanges.js";

const saved = { team: "SF", players: [
  { canonicalId: "qb1", name: "Brock Purdy", position: "QB", rank: 1, status: "Active" },
  { canonicalId: "qb2", name: "Backup QB", position: "QB", rank: 2, status: "Active" },
  { canonicalId: "wr3", name: "Third Receiver", position: "WR", rank: 3, status: "Active" },
  { canonicalId: "wr4", name: "Fourth Receiver", position: "WR", rank: 4, status: "Active" },
  { canonicalId: "rb1", name: "Lead Back", position: "RB", rank: 1, status: "Out" },
  { canonicalId: "te1", name: "Tight End", position: "TE", rank: 1, status: "Questionable" },
  { canonicalId: "lb1", name: "Linebacker", position: "LB", rank: 1, status: "Active" },
] };
const roster = (statuses) => ({ groups: { all: Object.entries(statuses).map(([gsisId, injuryStatus]) => ({ gsisId, fullName: gsisId, injuryStatus })) } });

test("flags key players ruled out or returning since the prediction, QB first", () => {
  const changes = teamNewsChanges(saved, roster({ qb1: "Out", qb2: "Out", wr3: "Questionable", wr4: "Out", rb1: null, te1: "Questionable", lb1: "IR" }));
  assert.deepEqual(changes.map((change) => [change.name, change.kind]), [
    ["Brock Purdy", "out"], ["Third Receiver", "doubt"], ["Lead Back", "returning"],
  ], "backups, depth beyond the top three receivers and defenders are left out; unchanged statuses say nothing");
  assert.equal(teamNewsSentence(changes[0], () => "49ers"), "Brock Purdy (49ers QB) is now listed out.");
  assert.equal(teamNewsSentence(changes[2], () => "49ers"), "Lead Back (49ers RB) was out but is no longer on the injury report.");
});

test("no news without a saved view, a live roster or a real change", () => {
  assert.deepEqual(teamNewsChanges(null, roster({ qb1: "Out" })), []);
  assert.deepEqual(teamNewsChanges(saved, null), []);
  assert.deepEqual(teamNewsChanges(saved, roster({ qb1: null, te1: "Questionable" })), []);
  assert.equal(currentStatus({ injuryStatus: "IR" }), "IR");
  assert.equal(currentStatus({ injuryStatus: "Sus" }), "Suspended");
  assert.equal(currentStatus({}), "Active");
  const ir = teamNewsChanges(saved, roster({ qb1: "IR" }));
  assert.equal(teamNewsSentence(ir[0]), "Brock Purdy (SF QB) is now listed on injured reserve.");
});
