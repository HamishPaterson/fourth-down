import assert from "node:assert/strict";
import { test } from "node:test";
import { PULL_TRIGGER, isDownwardPull, isInstalledApp, pullDistance, refreshUrl } from "../src/services/pullToRefresh.js";

test("pull distance is damped, capped, and zero for upward moves", () => {
  assert.equal(pullDistance(-20), 0);
  assert.equal(pullDistance(100), 50);
  assert.ok(pullDistance(PULL_TRIGGER * 2) >= PULL_TRIGGER, "a firm pull reaches the trigger");
  assert.equal(pullDistance(1000), 110);
});

test("only a mostly-downward drag counts as a pull", () => {
  assert.equal(isDownwardPull(0, 30), true);
  assert.equal(isDownwardPull(40, 30), false, "sideways swipe on a tab strip");
  assert.equal(isDownwardPull(0, 5), false, "a tap");
});

test("only the installed app draws its own pull-to-refresh", () => {
  assert.equal(isInstalledApp({ navigator: { standalone: true } }), true);
  assert.equal(isInstalledApp({ navigator: {}, matchMedia: () => ({ matches: true }) }), true);
  assert.equal(isInstalledApp({ navigator: {}, matchMedia: () => ({ matches: false }) }), false);
});

test("refresh reloads onto the same menu page", () => {
  const linkable = new Set(["predictions", "my-picks", "settings"]);
  const mine = new URL(refreshUrl("https://x.test/?__fourth_down_update_check=1", "my-picks", linkable, 5));
  assert.equal(mine.searchParams.get("page"), "my-picks");
  assert.equal(mine.searchParams.get("__fourth_down_refresh"), "5");
  assert.equal(mine.searchParams.has("__fourth_down_update_check"), false);
  assert.equal(new URL(refreshUrl("https://x.test/", "predictions", linkable)).searchParams.has("page"), false);
  assert.equal(new URL(refreshUrl("https://x.test/", "matchup", linkable)).searchParams.has("page"), false, "a game page falls back to the front");
});
