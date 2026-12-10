import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { checkSignInAddress } from "../vite.config.js";

const config = JSON.parse(fs.readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
const headers = Object.fromEntries(config.headers.find((rule) => rule.source === "/(.*)").headers.map(({ key, value }) => [key, value]));

test("every page refuses framing, injected scripts and unknown destinations", () => {
  const csp = Object.fromEntries(headers["Content-Security-Policy"].split("; ").map((part) => [part.split(" ")[0], part.split(" ").slice(1)]));
  assert.deepEqual(csp["script-src"], ["'self'"]);
  assert.deepEqual(csp["frame-ancestors"], ["'none'"]);
  assert.deepEqual(csp["object-src"], ["'none'"]);
  assert.ok(!csp["connect-src"].some((source) => source.includes("*")));
  assert.equal(headers["X-Frame-Options"], "DENY");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
});

test("the weekly data commit is authored by the repository owner, so a private repository still deploys", () => {
  const workflow = fs.readFileSync(new URL("../.github/workflows/weekly-update.yml", import.meta.url), "utf8");
  assert.match(workflow, /git config user\.email "\$\{GITHUB_REPOSITORY_OWNER_ID\}\+\$\{GITHUB_REPOSITORY_OWNER\}@users\.noreply\.github\.com"/);
  assert.doesNotMatch(workflow, /git config user\.name "github-actions/);
});

test("a build stops if the sign-in address would be blocked by the browser rules", () => {
  const allowed = headers["Content-Security-Policy"].match(/https:\/\/[a-z0-9]+\.supabase\.co/)[0];
  assert.doesNotThrow(() => checkSignInAddress(allowed));
  assert.doesNotThrow(() => checkSignInAddress(allowed + "/"));
  assert.throws(() => checkSignInAddress("https://someotherproject.supabase.co"), /sign-in would be blocked/);
});
