import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

test("a game in progress shows the live score and keeps our pick in the panel", async (t) => {
  const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
  t.after(() => vite.close());
  const { PickRow } = await vite.ssrLoadModule("/src/pages/Predictions.jsx");
  const prediction = {
    id: "2026-W13-DAL-SEA", season: 2026, week: 13, kickoff: "2026-12-08T01:15:00.000Z",
    awayCode: "DAL", homeCode: "SEA", fourthDownPick: "SEA", game: { venue: "Lumen Field" },
  };

  const upcoming = renderToStaticMarkup(createElement(PickRow, { prediction }));
  assert.match(upcoming, /Lumen Field/);
  assert.doesNotMatch(upcoming, /pick-row-live/);

  const live = { awayScore: 10, homeScore: 30, live: true, detail: "Halftime" };
  const html = renderToStaticMarkup(createElement(PickRow, { prediction, live }));
  assert.match(html, /class="pick-row-live-tag">Live</);
  assert.match(html, /DAL 10–30 SEA · Halftime/);
  assert.doesNotMatch(html, /Lumen Field/);
  assert.match(html, /aria-label="Our pick: /); // pick logo stays until the game is final

  const finished = renderToStaticMarkup(createElement(PickRow, { prediction, live: { ...live, live: false, detail: "Final" } }));
  assert.match(finished, /DAL 10–30 SEA · Final/);
  assert.doesNotMatch(finished, /pick-row-live-tag/);

  // Once the saved result is in, the row shows it and ignores the live feed.
  const graded = { ...prediction, actualAwayScore: 17, actualHomeScore: 34, actualWinner: "SEA" };
  const final = renderToStaticMarkup(createElement(PickRow, { prediction: graded, live }));
  assert.match(final, /Final score 17 to 34/);
  assert.doesNotMatch(final, /pick-row-live/);
});
