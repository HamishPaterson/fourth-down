import assert from "node:assert/strict";
import { test } from "node:test";
import { GAMBLING_NOTICE_FROM, GAMBLING_REGIONS, accountGamblingNotice, gamblingNoticeRecord, needsGamblingNotice,
  regionFromTimeZone } from "../src/services/gamblingRegions.js";

test("the device time zone gives a starting region the user confirms", () => {
  assert.equal(regionFromTimeZone("Australia/Brisbane"), "AU");
  assert.equal(regionFromTimeZone("Pacific/Auckland"), "NZ");
  assert.equal(regionFromTimeZone("Europe/London"), "UK");
  assert.equal(regionFromTimeZone("America/Toronto"), "CA");
  assert.equal(regionFromTimeZone("America/Chicago"), "US");
  assert.equal(regionFromTimeZone("America/Indiana/Indianapolis"), "US");
  assert.equal(regionFromTimeZone("Europe/Berlin"), "OTHER");
  assert.equal(regionFromTimeZone(undefined), "OTHER");
});

test("only accounts created after the notice started must accept it, and only once", () => {
  const after = new Date(Date.parse(GAMBLING_NOTICE_FROM) + 60000).toISOString();
  const before = new Date(Date.parse(GAMBLING_NOTICE_FROM) - 60000).toISOString();
  assert.equal(needsGamblingNotice({ created_at: before, user_metadata: {} }), false, "existing accounts are not asked");
  assert.equal(needsGamblingNotice({ created_at: after, user_metadata: {} }), true);
  const accepted = { created_at: after, user_metadata: { gambling_notice: gamblingNoticeRecord("NZ", new Date(after)) } };
  assert.equal(needsGamblingNotice(accepted), false);
  assert.equal(accountGamblingNotice(accepted).region, "NZ");
  assert.equal(needsGamblingNotice({ created_at: after, user_metadata: { gambling_notice: { version: 1, region: "XX" } } }), true);
  assert.equal(needsGamblingNotice(null), false);
  assert.throws(() => gamblingNoticeRecord("XX"));
});

test("every region has a legal age, its rules and at least one help service with a link", () => {
  for (const [code, region] of Object.entries(GAMBLING_REGIONS)) {
    assert.ok(region.age >= 18, code);
    assert.ok(region.rules.length, code);
    assert.ok(region.help.length && region.help.every((item) => /^https:\/\//.test(item.href)), code);
  }
});
