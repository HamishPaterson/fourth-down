import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("late team news shows the change, what the model now says, and that the pick stands", async (t) => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  t.after(() => vite.close());
  const { default: LateNewsUpdate } = await vite.ssrLoadModule("/src/components/LateNewsUpdate.jsx");
  const update = {
    pick: "DAL", savedPick: "SF", pickChanged: true, weatherChanged: true, checkedAt: "2026-12-12T02:10:00Z",
    awayWinProbability: 0.53, homeWinProbability: 0.47, savedAwayWinProbability: 0.4, savedHomeWinProbability: 0.6,
    changes: [{ team: "SF", name: "Brock Purdy", position: "QB", before: "Active", now: "Out", kind: "out" }],
    weather: { after: { temperature: 9, windSpeed: 31, precipitation: 70, available: true } },
  };
  const html = renderToStaticMarkup(createElement(LateNewsUpdate, { update, awayCode: "DAL", homeCode: "SF" }));
  assert.match(html, /Team news since this pick/);
  assert.match(html, /Brock Purdy \(49ers QB\) is now listed out/);
  assert.match(html, /now favours the Cowboys \(53%\)/);
  assert.match(html, /Our pick stays the 49ers/);
  assert.match(html, /wind 31 km\/h, 70% chance of rain/);
  assert.match(html, /is-flipped/);
  const steady = renderToStaticMarkup(createElement(LateNewsUpdate, {
    update: { ...update, pick: "SF", pickChanged: false, weatherChanged: false, awayWinProbability: 0.45, homeWinProbability: 0.55 },
    awayCode: "DAL", homeCode: "SF" }));
  assert.match(steady, /still has the 49ers ahead: 55% to win \(was 60%\)/);
  assert.equal(renderToStaticMarkup(createElement(LateNewsUpdate, { update: null })), "");
});
