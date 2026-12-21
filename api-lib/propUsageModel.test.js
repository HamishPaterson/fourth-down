import assert from "node:assert/strict";
import { test } from "node:test";
import { LOG_COLUMNS, PROP_MODEL_VERSION, buildPlayerGameLogs, createPropUsageModel, propResult } from "./propUsageModel.js";

const play = (extra) => ({ season: "2026", season_type: "REG", week: "1", posteam: "KC", defteam: "LV", play_type: "pass",
  two_point_attempt: "0", complete_pass: "0", pass_attempt: "0", sack: "0", rush_attempt: "0", ...extra });

test("game logs count every season snap, playoffs included, except two-point tries and no-plays", () => {
  const logs = buildPlayerGameLogs({ season: 2026, generatedAt: "2026-12-01T00:00:00Z", pbpRows: [
    play({ passer_player_id: "QB", receiver_player_id: "WR", pass_attempt: "1", complete_pass: "1", passing_yards: "12", receiving_yards: "12" }),
    play({ passer_player_id: "QB", receiver_player_id: "WR", pass_attempt: "1" }),
    play({ rusher_player_id: "RB", rush_attempt: "1", rushing_yards: "7", play_type: "run" }),
    play({ receiver_player_id: "WR", complete_pass: "1", receiving_yards: "50", two_point_attempt: "1" }),
    play({ rusher_player_id: "RB", rush_attempt: "1", rushing_yards: "40", play_type: "no_play" }),
    play({ rusher_player_id: "RB", rush_attempt: "1", rushing_yards: "30", season_type: "POST", week: "19" }),
    play({ rusher_player_id: "RB", rush_attempt: "1", rushing_yards: "9", season_type: "PRE" }),
    play({ passer_player_id: "QB", pass_attempt: "1", sack: "1", passing_yards: "0", posteam: "LA", defteam: "WAS", week: "2" }),
  ], snapRows: [{ season: "2026", game_type: "REG", week: "1", pfr_player_id: "pfrWR", offense_pct: "0.85", team: "KC", opponent: "LV" }],
  playerRows: [{ gsis_id: "WR", pfr_id: "pfrWR" }] });
  const row = (id, week) => Object.fromEntries(LOG_COLUMNS.map((c, i) => [c, logs.players[id].find((r) => r[0] === week)[i]]));
  assert.deepEqual({ ...row("WR", 1) }, { week: 1, team: "KC", opp: "LV", targets: 2, receptions: 1, receivingYards: 12,
    carries: 0, rushingYards: 0, passAttempts: 0, passingYards: 0, snapShare: 0.85 });
  assert.equal(row("RB", 1).carries, 1);
  assert.equal(row("RB", 1).rushingYards, 7);
  assert.equal(row("QB", 1).passAttempts, 2);
  assert.equal(row("QB", 2).passAttempts, 0, "a sack is not a pass attempt");
  assert.equal(row("QB", 2).team, "LAR");
  assert.equal(row("QB", 2).opp, "WSH");
  assert.equal(row("RB", 19).rushingYards, 30, "a Wild Card game is Week 19");
  assert.equal(logs.latestWeek, 19);
});

// A league of 40 receivers over 9 weeks with steady, slightly noisy usage.
function league({ extraWeek = null } = {}) {
  const players = {};
  for (let p = 0; p < 40; p += 1) {
    const rows = [];
    for (let week = 1; week <= 9; week += 1) {
      const targets = 3 + (p % 8) + ((week * 7 + p) % 3) - 1;
      const yards = Math.round(targets * (7 + ((week + p) % 5) - 2));
      rows.push([week, `T${p % 16}`, `T${(p + week) % 16}`, targets, Math.round(targets * .65), yards, 0, 0, 0, 0, 0.8]);
    }
    if (extraWeek && p === 0) rows.push([10, "T0", "T5", 30, 25, 400, 0, 0, 0, 0, 0.9]);
    players[`P${p}`] = rows;
  }
  return { columns: [...LOG_COLUMNS], latestWeek: extraWeek ? 10 : 9, players };
}

test("chances use only earlier weeks: a later game changes nothing", () => {
  const ask = { playerId: "P0", week: 9, opponent: "T9", marketKey: "player_reception_yds", line: 20.5 };
  const before = createPropUsageModel(league()).probability(ask);
  const after = createPropUsageModel(league({ extraWeek: true })).probability(ask);
  assert.ok(before);
  assert.deepEqual(after, before);
  assert.equal(before.version, PROP_MODEL_VERSION);
});

test("a higher line means a lower chance of the over, and chances stay toned down", () => {
  const model = createPropUsageModel(league());
  const at = (line) => model.probability({ playerId: "P7", week: 9, opponent: "T3", marketKey: "player_reception_yds", line }).probabilityOver;
  assert.ok(at(40.5) > at(70.5));
  assert.ok(at(70.5) > at(110.5));
  for (const line of [0.5, 40.5, 300.5]) assert.ok(at(line) >= 0.25 && at(line) <= 0.75, "halfway to 50/50 caps chances at 25-75%");
});

test("no view without three earlier games, for untested markets, or without a line", () => {
  const model = createPropUsageModel(league());
  assert.equal(model.probability({ playerId: "P1", week: 3, opponent: "T2", marketKey: "player_receptions", line: 3.5 }), null);
  assert.equal(model.probability({ playerId: "P1", week: 9, opponent: "T2", marketKey: "player_anytime_td", line: 0.5 }), null);
  assert.equal(model.probability({ playerId: "P1", week: 9, opponent: "T2", marketKey: "player_pass_tds", line: 1.5 }), null);
  assert.equal(model.probability({ playerId: "P1", week: 9, opponent: "T2", marketKey: "player_receptions", line: null }), null);
  assert.equal(model.probability({ playerId: "nobody", week: 9, opponent: "T2", marketKey: "player_receptions", line: 3.5 }), null);
});

test("props settle on the full-game stat", () => {
  const game = { receptions: 6, receivingYards: 71, carries: 3, rushingYards: 12, passingYards: 0 };
  assert.equal(propResult("player_receptions", game), 6);
  assert.equal(propResult("player_rush_reception_yds", game), 83);
  assert.equal(propResult("player_anytime_td", game), null);
  assert.equal(propResult("player_receptions", null), null);
});

test("hit rates count how often the line was cleared in the latest earlier games", () => {
  const model = createPropUsageModel(league());
  const rate = model.hitRate({ playerId: "P0", week: 9, marketKey: "player_reception_yds", line: 15.5, last: 5 });
  assert.equal(rate.games, 5);
  assert.equal(rate.over + rate.under, 5);
  const rows = league().players.P0.filter((row) => row[0] < 9).slice(-5);
  assert.equal(rate.over, rows.filter((row) => row[5] > 15.5).length);
  assert.equal(model.hitRate({ playerId: "P0", week: 1, marketKey: "player_reception_yds", line: 15.5 }), null);
  assert.equal(model.hitRate({ playerId: "P0", week: 9, marketKey: "player_anytime_td", line: 0.5 }), null);
});
