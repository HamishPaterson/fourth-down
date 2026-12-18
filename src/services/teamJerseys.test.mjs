import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import NUMBERS from "../../data/jersey-numbers-2026.js";
import { TEAM_THEMES, getTeamTheme } from "./teamThemes.js";
import { badgeFor, jerseyFor, uniformFor } from "./teamHelmets.js";

const codes = Object.keys(TEAM_THEMES);
const publicFile = (path) => new URL(`../../public${path}`, import.meta.url);

test("every team has a uniform and a jersey, the jersey with its best-rated player's number", () => {
  assert.equal(codes.length, 32);
  for (const code of codes) {
    const entry = NUMBERS.numbers[code];
    assert.match(entry?.number || "", /^\d{1,2}$/, code);
    const uniform = uniformFor(code);
    assert.ok(existsSync(publicFile(badgeFor(code))), badgeFor(code));
    assert.ok(existsSync(publicFile(uniform)), uniform);
    for (const path of [jerseyFor(code)]) {
      const svg = readFileSync(publicFile(path), "utf8");
      assert.ok(svg.includes(`>${entry.number}</text>`), `${path} wears ${entry.number}`);
      assert.doesNotMatch(svg, /<image|href=/, `${path} is drawn, not a copied picture`);
    }
  }
  assert.equal(jerseyFor("XYZ"), null);
});

test("no NFL team or conference logos are served or referenced", () => {
  assert.equal(existsSync(publicFile("/logos")), false);
  assert.equal(existsSync(publicFile("/conferences")), false);
  for (const code of codes) assert.equal(getTeamTheme(code)["--team-watermark"], `url("/jerseys/${code}.svg")`);
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(new URL(`${entry.name}/`, dir)) : [new URL(entry.name, dir)]);
  for (const file of walk(new URL("../", import.meta.url)).filter((url) => /\.(jsx?|css)$/.test(url.pathname))) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /\/logos\/|\/conferences\//, file.pathname);
  }
});
