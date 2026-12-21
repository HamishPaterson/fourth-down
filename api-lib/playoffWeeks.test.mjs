import test from "node:test";
import assert from "node:assert/strict";
import { appWeekOf, sourceWeekOf, countsForSeason, multiLegCount, weekLabel, weekPhrase, isSeasonWeek, roundGames }
  from "../src/services/seasonWeeks.js";
import { getLockCycle, playoffLockKey } from "./weeklyMulti.js";
import { inLockDayWindow } from "./lockDayRefresh.js";
import { validLockPlan } from "./weeklyMultiReadiness.js";
import { getCurrentWeekWindow } from "../api/nfl/odds.js";

const iso = (ms) => new Date(ms).toISOString();

test("every source's playoff numbering becomes Weeks 19–22; the Pro Bowl and preseason are left out", () => {
  // BALLDONTLIE and ESPN: postseason rounds 1, 2, 3, (4 = Pro Bowl), 5.
  assert.deepEqual([1, 2, 3, 4, 5].map((week) => appWeekOf({ week, postseason: true })), [19, 20, 21, null, 22]);
  // nflverse already numbers the rounds 19–22.
  assert.equal(appWeekOf({ week: 19, game_type: "WC" }), 19);
  assert.equal(appWeekOf({ week: 22, season_type: "POST" }), 22);
  // Regular season unchanged; preseason and out-of-range weeks are not season games.
  assert.equal(appWeekOf({ week: 7 }), 7);
  assert.equal(appWeekOf({ week: 7, season_type: "REG" }), 7);
  assert.equal(appWeekOf({ week: 2, season_type: "PRE" }), null);
  assert.equal(appWeekOf({ week: 19 }), null, "a week past 18 must be marked postseason");
  // Already mapped games stay as they are.
  assert.equal(appWeekOf({ week: 20, postseason: true }), 20);
  assert.deepEqual(sourceWeekOf(22), { postseason: true, week: 5 });
  assert.deepEqual(sourceWeekOf(9), { postseason: false, week: 9 });
  assert.ok(isSeasonWeek(22) && !isSeasonWeek(23) && !isSeasonWeek(0));
  assert.deepEqual([19, 20, 21, 22].map(roundGames), [6, 4, 2, 1]);
});

test("playoff plays and snaps count towards the season's stats", () => {
  assert.ok(["REG", "POST", "WC", "DIV", "CON", "SB", "post"].every(countsForSeason));
  assert.ok(!countsForSeason("PRE") && !countsForSeason(""));
});

test("rounds have names on the page", () => {
  assert.equal(weekLabel(7), "Week 7");
  assert.equal(weekLabel(19), "Wild Card round");
  assert.equal(weekLabel(22), "Super Bowl");
  assert.equal(weekPhrase(21), "the Conference Championships");
  assert.equal(weekPhrase(3), "Week 3");
});

test("the Multi has one leg per game up to five, and none for the Super Bowl", () => {
  assert.deepEqual([8, 18, 19, 20, 21, 22].map(multiLegCount), [5, 5, 5, 4, 2, 0]);
});

test("each round's week window holds its games; the Super Bowl window covers the Pro Bowl gap", () => {
  const window = (at) => { const w = getCurrentWeekWindow(Date.parse(at)); return [w.week, iso(w.start), iso(w.end)]; };
  assert.deepEqual(window("2027-01-16T21:30:00Z"), [19, "2027-01-12T12:00:00.000Z", "2027-01-19T12:00:00.000Z"]);
  // Monday's Wild Card game (Tuesday morning UTC) stays in Week 19.
  assert.ok(getCurrentWeekWindow(Date.parse("2027-01-19T01:15:00Z")).end > Date.parse("2027-01-19T01:15:00Z"));
  assert.deepEqual(window("2027-02-14T23:30:00Z"), [22, "2027-02-02T12:00:00.000Z", "2027-02-16T12:00:00.000Z"]);
});

test("playoff Multis lock on the morning of the round's first game, not Thursday", () => {
  // 00:00 UTC is 10 am Brisbane; the lock runs from 8 am.
  assert.deepEqual([19, 20, 21, 22].map((week) => iso(playoffLockKey(week))),
    ["2027-01-16T00:00:00.000Z", "2027-01-23T00:00:00.000Z", "2027-01-31T00:00:00.000Z", "2027-02-14T00:00:00.000Z"]);
  assert.equal(playoffLockKey(18), null);
  // Week 18 still locks on Thursday.
  assert.equal(iso(getLockCycle(new Date("2027-01-06T12:00:00Z")).targetLockAt), "2027-01-07T00:00:00.000Z");
  // From Tuesday of the Wild Card week, the next lock is Saturday's.
  const wildCard = getLockCycle(new Date("2027-01-12T08:00:00Z"));
  assert.equal(iso(wildCard.targetLockAt), "2027-01-16T00:00:00.000Z");
  assert.equal(iso(wildCard.lockAt), "2027-01-07T00:00:00.000Z", "the most recent key is still Week 18's");
  // A Wild Card kickoff's key is its own round's (used for the prediction cutoff).
  assert.equal(iso(getLockCycle(new Date("2027-01-16T21:30:00Z")).lockAt), "2027-01-16T00:00:00.000Z");
  assert.equal(iso(getLockCycle(new Date("2027-02-03T00:00:00Z")).targetLockAt), "2027-02-14T00:00:00.000Z");
});

test("lock morning is the three hours before the key, in the regular season and the playoffs", () => {
  assert.ok(inLockDayWindow(new Date("2026-12-09T21:30:00Z")), "Thursday 7:30 am Brisbane");
  assert.ok(!inLockDayWindow(new Date("2026-12-10T00:00:00Z")), "10 am is the end");
  assert.ok(!inLockDayWindow(new Date("2027-01-13T21:30:00Z")), "no Thursday lock in the Wild Card week");
  assert.ok(inLockDayWindow(new Date("2027-01-15T21:30:00Z")), "Saturday 7:30 am Brisbane, Wild Card");
  assert.ok(inLockDayWindow(new Date("2027-01-30T22:00:00Z")), "Sunday 8 am Brisbane, Conference");
});

test("a lock plan may use the round's key; any other non-Thursday key is refused", () => {
  const now = new Date("2027-01-15T22:30:00Z");
  const plan = (week, lockAt, kickoffs) => ({
    lock_at: lockAt, prepared_at: "2027-01-15T21:00:00Z", source: "server-prepared", season: 2026, week,
    expected_game_count: kickoffs.length,
    games: kickoffs.map((kickoff, index) => ({ away: ["BUF", "KC", "SF", "DAL", "GB", "LAR"][index],
      home: ["DEN", "PIT", "PHI", "NYG", "CHI", "SEA"][index], kickoff })),
  });
  const wildCard = ["2027-01-16T21:30:00Z", "2027-01-17T01:15:00Z", "2027-01-17T18:00:00Z",
    "2027-01-17T21:30:00Z", "2027-01-18T01:15:00Z", "2027-01-19T01:15:00Z"];
  assert.equal(validLockPlan(plan(19, "2027-01-16T00:00:00.000Z", wildCard), now), true);
  assert.equal(validLockPlan(plan(19, "2027-01-17T00:00:00.000Z", wildCard.slice(2)), now), false, "not the round's key");
  assert.equal(validLockPlan(plan(20, "2027-01-16T00:00:00.000Z", wildCard), now), false, "another round's key");
  assert.equal(validLockPlan(plan(23, "2027-01-16T00:00:00.000Z", wildCard), now), false);
});
