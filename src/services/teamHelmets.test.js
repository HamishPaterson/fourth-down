import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { TEAM_ACCENTS } from "./teamAccent.js";
import { helmetFor, showHelmetInTab } from "./teamHelmets.js";

const file = (path) => new URL(`../../public${path}`, import.meta.url);

test("every team has its own helmet, and no team has one too", () => {
  const codes = Object.keys(TEAM_ACCENTS);
  assert.equal(codes.length, 32);
  for (const code of codes) assert.equal(helmetFor(code), `/helmets/${code}.svg`);
  for (const path of [...codes, null].map(helmetFor)) assert.ok(existsSync(file(path)), path);
  assert.equal(new Set(codes.map((code) => readFileSync(file(helmetFor(code)), "utf8"))).size, 32);
  for (const bad of [null, undefined, "XXX", "toString"]) assert.equal(helmetFor(bad), "/helmets/none.svg");
});

test("the browser tab follows the favourite team", () => {
  const attributes = { sizes: "32x32", type: "image/png", href: "/favicon-32.png" };
  const icon = { setAttribute: (k, v) => { attributes[k] = v; }, removeAttribute: (k) => { delete attributes[k]; } };
  showHelmetInTab("KC", { querySelector: () => icon });
  assert.deepEqual(attributes, { type: "image/svg+xml", href: "/helmets/KC.svg" });
  showHelmetInTab("KC", { querySelector: () => null });
});
