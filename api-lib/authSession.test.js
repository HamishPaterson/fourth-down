import test from "node:test";
import assert from "node:assert/strict";
import { createAuthSession } from "../src/services/authSession.js";

const flush = () => new Promise((resolve) => setImmediate(resolve));
function fixture(initial = null) {
  let callback, current = initial;
  const profiles = new Map(), writes = [], states = [], authCalls = [];
  const session = (id) => ({ access_token: `jwt-${id}`, user: { id, email: `${id}@example.test` } });
  const client = {
    auth: {
      onAuthStateChange(fn) { callback = fn; return { data: { subscription: { unsubscribe() { callback = null; } } } }; },
      async getSession() { return { data: { session: current }, error: null }; },
      async signInWithPassword(credentials) {
        authCalls.push(["signIn", credentials]);
        current = session(credentials.email.split("@")[0]);
        callback?.("SIGNED_IN", current);
        return { data: { session: current }, error: null };
      },
      async signUp(credentials) {
        authCalls.push(["signUp", credentials]);
        const id = credentials.email.split("@")[0];
        profiles.set(id, false);
        current = session(id);
        callback?.("SIGNED_IN", current);
        return { data: { session: current }, error: null };
      },
      async signOut() { current = null; callback?.("SIGNED_OUT", null); return { error: null }; },
    },
    from(table) {
      assert.equal(table, "app_users");
      let id;
      return {
        select(value) { assert.equal(value, "user_id, approved"); return this; },
        eq(key, value) { assert.equal(key, "user_id"); id = value; return this; },
        async maybeSingle() { return { data: profiles.has(id) ? { user_id: id, approved: profiles.get(id) } : null, error: null }; },
      };
    },
  };
  return { client, profiles, states, writes, authCalls, session,
    emit(next, event = "SIGNED_IN") { current = next; callback?.(event, next); } };
}

test("no session resolves to sign in; signup calls Supabase and never grants approval", async () => {
  const f = fixture(), controller = createAuthSession(f.client, (state) => f.states.push(state));
  const stop = controller.start();
  await flush();
  assert.equal(f.states.at(-1).status, "signedOut");
  await controller.signUp("new@example.test", "purple tractor lemon");
  await flush();
  assert.deepEqual(f.authCalls, [["signUp", { email: "new@example.test", password: "purple tractor lemon" }]]);
  assert.equal(f.states.at(-1).status, "pending");
  assert.equal(f.profiles.get("new"), false);
  assert.deepEqual(f.writes, []);
  stop();
});

test("approved session restores on remount; sign out returns to login and accounts stay isolated", async () => {
  const f = fixture();
  f.profiles.set("approved", true);
  f.profiles.set("pending", false);
  let controller = createAuthSession(f.client, (state) => f.states.push(state));
  let stop = controller.start();
  await flush();
  await controller.signIn("approved@example.test", "password");
  await flush();
  assert.equal(f.states.at(-1).status, "approved");
  stop();
  controller = createAuthSession(f.client, (state) => f.states.push(state));
  stop = controller.start();
  await flush();
  assert.equal(f.states.at(-1).status, "approved");
  f.emit(f.session("pending"));
  await flush();
  assert.equal(f.states.at(-1).status, "pending");
  await controller.signOut();
  assert.equal(f.states.at(-1).status, "signedOut");
  stop();
});

test("approval removal and API denial immediately remove app access", async () => {
  const f = fixture();
  f.profiles.set("user", true);
  const controller = createAuthSession(f.client, (state) => f.states.push(state));
  const stop = controller.start();
  await controller.signIn("user@example.test", "password");
  await flush();
  assert.equal(f.states.at(-1).status, "approved");
  f.profiles.set("user", false);
  controller.deny(403);
  assert.equal(f.states.at(-1).status, "pending");
  await controller.retry();
  assert.equal(f.states.at(-1).status, "pending");
  controller.deny(401);
  assert.equal(f.states.at(-1).status, "signedOut");
  stop();
});

test("late session restoration and approval reads cannot resurrect a signed-out app", async () => {
  const f = fixture();
  let finishSession, finishProfile;
  f.client.auth.getSession = () => new Promise((resolve) => { finishSession = resolve; });
  f.client.from = () => ({
    select() { return this; }, eq() { return this; },
    maybeSingle: () => new Promise((resolve) => { finishProfile = resolve; }),
  });
  const controller = createAuthSession(f.client, (state) => f.states.push(state));
  const stop = controller.start();
  f.emit(f.session("late"));
  await controller.signOut();
  finishProfile({ data: { user_id: "late", approved: true }, error: null });
  finishSession({ data: { session: f.session("late") }, error: null });
  await flush();
  assert.equal(f.states.at(-1).status, "signedOut");
  stop();
});

test("confirmation-required signup does not imply a session or approval", async () => {
  const f = fixture();
  f.client.auth.signUp = async (credentials) => {
    f.authCalls.push(["signUp", credentials]);
    return { data: { session: null, user: { id: "confirmation-user" } }, error: null };
  };
  const controller = createAuthSession(f.client, (state) => f.states.push(state));
  const stop = controller.start();
  await flush();
  await controller.signUp("confirm@example.test", "purple tractor lemon");
  assert.equal(f.states.at(-1).status, "signedOut");
  stop();
});

test("missing own-row evidence fails closed and stopped controllers cannot emit approval", async () => {
  const f = fixture();
  const controller = createAuthSession(f.client, (state) => f.states.push(state));
  const stop = controller.start();
  f.emit(f.session("missing"));
  await flush();
  assert.equal(f.states.at(-1).status, "error");
  assert.match(f.states.at(-1).error, /approval record/);
  stop();
  const count = f.states.length;
  f.emit(f.session("other"));
  await flush();
  assert.equal(f.states.length, count);
});

for (const event of ["SIGNED_IN", "TOKEN_REFRESHED", "USER_UPDATED"]) {
  test(`approved same-user ${event} revalidation never emits an unmounting gate state`, async () => {
    const f = fixture();
    f.profiles.set("user", true);
    const controller = createAuthSession(f.client, (state) => f.states.push(state));
    const stop = controller.start();
    await controller.signIn("user@example.test", "password");
    await flush();
    f.states.length = 0;
    let finish;
    f.client.from = () => ({
      select() { return this; }, eq() { return this; },
      maybeSingle: () => new Promise((resolve) => { finish = resolve; }),
    });
    const refreshed = { ...f.session("user"), access_token: "refreshed-jwt" };
    f.emit(refreshed, event);
    await flush();
    assert.deepEqual(f.states.map((state) => state.status), ["approved"]);
    assert.equal(f.states[0].session.access_token, "refreshed-jwt");
    finish({ data: { user_id: "user", approved: true }, error: null });
    await flush();
    assert.deepEqual(f.states.map((state) => state.status), ["approved", "approved"]);
    stop();
  });
}

test("background approval errors are visible without replacing the approved app; retry and revocation still work", async () => {
  const f = fixture();
  f.profiles.set("user", true);
  const controller = createAuthSession(f.client, (state) => f.states.push(state));
  const stop = controller.start();
  await controller.signIn("user@example.test", "password");
  await flush();
  const from = f.client.from;
  f.client.from = () => ({
    select() { return this; }, eq() { return this; },
    async maybeSingle() { return { data: null, error: { message: "offline" } }; },
  });
  await controller.retry();
  assert.equal(f.states.at(-1).status, "approved");
  assert.match(f.states.at(-1).error, /Unable to verify/);
  f.client.from = from;
  await controller.retry();
  assert.equal(f.states.at(-1).status, "approved");
  assert.equal(f.states.at(-1).error, undefined);
  f.profiles.set("user", false);
  await controller.retry();
  assert.equal(f.states.at(-1).status, "pending");
  f.emit(f.session("user"), "SIGNED_OUT");
  await flush();
  assert.equal(f.states.at(-1).status, "signedOut");
  stop();
});

function recoveryFixture(f) {
  const calls = [];
  f.client.auth.resetPasswordForEmail = async (email, options) => { calls.push(["reset", email, options]); return { error: null }; };
  f.client.auth.updateUser = async (attributes) => { calls.push(["update", attributes]); return { data: {}, error: null }; };
  return calls;
}

test("forgot password emails a reset link back to the app", async () => {
  const f = fixture(), calls = recoveryFixture(f);
  const controller = createAuthSession(f.client, (state) => f.states.push(state));
  const stop = controller.start();
  await flush();
  await controller.requestPasswordReset("someone@example.test", "https://fourth-down.example.test");
  assert.deepEqual(calls, [["reset", "someone@example.test", { redirectTo: "https://fourth-down.example.test" }]]);
  assert.equal(f.states.at(-1).status, "signedOut");
  stop();
});

test("a reset link must set a new password before the app opens, even for an approved account", async () => {
  const f = fixture(), calls = recoveryFixture(f);
  f.profiles.set("approved", true);
  const controller = createAuthSession(f.client, (state) => f.states.push(state));
  const stop = controller.start();
  await flush();
  f.emit(f.session("approved"), "PASSWORD_RECOVERY");
  await flush();
  assert.equal(f.states.at(-1).status, "recovery");
  assert.ok(!f.states.slice(1).some((state) => state.status === "approved"), "app never opened mid-recovery");
  await controller.setNewPassword("brand-new-pass");
  await flush();
  assert.deepEqual(calls, [["update", { password: "brand-new-pass" }]]);
  assert.equal(f.states.at(-1).status, "approved");
  stop();
});

test("a page opened from a reset link starts in recovery, and cancelling signs out", async () => {
  const f = fixture(), calls = recoveryFixture(f);
  f.profiles.set("approved", true);
  f.emit(f.session("approved"));
  const controller = createAuthSession(f.client, (state) => f.states.push(state), { recovering: true });
  const stop = controller.start();
  await flush();
  assert.equal(f.states.at(-1).status, "recovery");
  await controller.signOut();
  await flush();
  assert.equal(f.states.at(-1).status, "signedOut");
  assert.deepEqual(calls, []);
  stop();
});
