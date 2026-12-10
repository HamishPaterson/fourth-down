import assert from "node:assert/strict";
import test from "node:test";
import { passwordProblem } from "./passwordRules.js";
import { createAuthSession } from "./authSession.js";

test("new passwords must be long enough and not easy to guess", () => {
  assert.match(passwordProblem("short1234"), /at least 10/);
  assert.match(passwordProblem(""), /at least 10/);
  assert.match(passwordProblem("Password123"), /easy to guess/);
  assert.match(passwordProblem("aaaaaaaaaaaa"), /easy to guess/);
  assert.match(passwordProblem("someone.long@example.com", "Someone.Long@example.com"), /email/);
  assert.equal(passwordProblem("purple tractor lemon"), null);
});

test("a weak password never reaches sign-up or reset, but an old short one can still sign in", async () => {
  const calls = [];
  const ok = (name) => async () => { calls.push(name); return { data: {}, error: null }; };
  const auth = createAuthSession({ auth: { signUp: ok("signUp"), updateUser: ok("updateUser"), signInWithPassword: ok("signIn") } }, () => {});
  await assert.rejects(auth.signUp("a@example.com", "sixsix"), /at least 10/);
  await assert.rejects(auth.setNewPassword("sixsix"), /at least 10/);
  assert.deepEqual(calls, []);
  await auth.signIn("a@example.com", "sixsix");
  await auth.signUp("a@example.com", "purple tractor lemon");
  assert.deepEqual(calls, ["signIn", "signUp"]);
});
