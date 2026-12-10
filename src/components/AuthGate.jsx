import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { getAuthClient } from "../services/supabaseAuth.js";
import { createAuthSession } from "../services/authSession.js";
import { MIN_PASSWORD_LENGTH } from "../services/passwordRules.js";
import { GamblingNoticeForm } from "./ResponsibleGambling.jsx";
import { detectRegion, gamblingNoticeRecord, needsGamblingNotice, rememberRegion } from "../services/gamblingRegions.js";

const ApprovedApp = lazy(() => import("../App.jsx"));

// Supabase sends people back from a reset email with the result in the address hash.
function resetLinkState() {
  const hash = typeof window === "undefined" ? "" : window.location.hash;
  return { opened: /type=recovery/.test(hash), failed: /error_code=otp_expired|error=access_denied/.test(hash) };
}
// Read once on load, before Supabase clears the hash.
const resetLink = resetLinkState();
const EXPIRED_RESET_LINK = "That reset link has expired or was already used. Ask for a new one below.";

export default function AuthGate() {
  const [state, setState] = useState({ status: "loading", session: null });
  const [actionError, setActionError] = useState(resetLink.failed ? EXPIRED_RESET_LINK : null);
  const [busy, setBusy] = useState(false);
  const [createAccount, setCreateAccount] = useState(false);
  const [resetPassword, setResetPassword] = useState(false);
  const [message, setMessage] = useState(null);
  const [noticeAccepted, setNoticeAccepted] = useState(null);
  const controller = useRef(null);
  useEffect(() => {
    let auth;
    try {
      auth = createAuthSession(getAuthClient(), setState, { recovering: resetLink.opened });
    } catch (error) {
      setState({ status: "error", session: null, error: error.message });
      return;
    }
    controller.current = auth;
    const stop = auth.start();
    const deny = (event) => auth.deny(event.detail);
    window.addEventListener("fourth-down:access-denied", deny);
    return () => {
      stop();
      controller.current = null;
      window.removeEventListener("fourth-down:access-denied", deny);
    };
  }, []);

  async function act(action) {
    setBusy(true);
    setActionError(null);
    try { await action(); }
    catch (error) { setActionError(error.message); }
    finally { setBusy(false); }
  }
  function submit(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const email = String(fields.get("email")).trim();
    if (resetPassword) {
      void act(async () => {
        await controller.current.requestPasswordReset(email, window.location.origin);
        setMessage("If an account uses that email, we've sent it a link to reset the password. Open it on this device.");
        setResetPassword(false);
      });
      return;
    }
    const password = String(fields.get("password"));
    const region = String(fields.get("gamblingRegion") || "");
    void act(async () => {
      if (createAccount) {
        if (fields.get("gamblingNotice") !== "on") throw new Error("Please read and accept the gambling notice.");
        const notice = gamblingNoticeRecord(region);
        await controller.current.signUp(email, password, { gambling_notice: notice, gambling_region: region });
        rememberRegion(region);
        setMessage("Account created. Check your email if confirmation is required. Access requires administrator approval.");
      } else {
        await controller.current.signIn(email, password);
      }
    });
  }
  function submitNewPassword(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const password = String(fields.get("password"));
    void act(async () => {
      if (password !== String(fields.get("confirm"))) throw new Error("The two passwords don't match.");
      await controller.current.setNewPassword(password);
      setMessage(null);
    });
  }
  if (state.status === "recovery") {
    return <main className="auth-page">
      <section className="card auth-card">
        <h1>Fourth Down</h1>
        <h2>Set a new password</h2>
        <p>For {state.session.user.email}</p>
        <form onSubmit={submitNewPassword}>
          <label>New password (at least {MIN_PASSWORD_LENGTH} characters)<input name="password" type="password" minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" required /></label>
          <label>Type it again<input name="confirm" type="password" minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" required /></label>
          <button className="primary" type="submit" disabled={busy}>Save password</button>
        </form>
        <button type="button" disabled={busy} onClick={() => act(() => controller.current.signOut())}>Cancel</button>
        {actionError && <p role="alert">{actionError}</p>}
      </section>
    </main>;
  }
  // New accounts accept the gambling notice once, on first sign-in, if they didn't at sign-up.
  const user = state.session?.user;
  if (state.status === "approved" && needsGamblingNotice(user) && noticeAccepted !== user.id) {
    return <main className="auth-page">
      <section className="card auth-card gambling-notice-card">
        <h1>Fourth Down</h1>
        <GamblingNoticeForm initialRegion={detectRegion()} busy={busy} onAccept={(region) => act(async () => {
          await controller.current.updateMetadata({ gambling_notice: gamblingNoticeRecord(region), gambling_region: region });
          rememberRegion(region);
          setNoticeAccepted(user.id);
        })} />
        {actionError && <p role="alert">{actionError}</p>}
        <button type="button" disabled={busy} onClick={() => act(() => controller.current.signOut())}>Sign out</button>
      </section>
    </main>;
  }
  if (state.status === "approved") {
    return <>
      <div className="auth-account-bar">
        <span>{state.session.user.email}</span>
        <button type="button" disabled={busy} onClick={() => act(() => controller.current.signOut())}>Sign out</button>
        {actionError && <p role="alert">{actionError}</p>}
        {state.error && <p role="alert">{state.error}
          <button type="button" disabled={busy} onClick={() => act(() => controller.current.retry())}>Check approval</button>
        </p>}
      </div>
      <Suspense fallback={<p role="status">Loading Fourth Down...</p>}><ApprovedApp /></Suspense>
    </>;
  }
  return <main className="auth-page">
    <section className="card auth-card">
      <h1>Fourth Down</h1>
      {state.status === "loading" && <p role="status">Checking your session and approval...</p>}
      {state.status === "pending" && <>
        <h2>Awaiting Approval</h2>
        <p>Your account is signed in. An administrator must approve access before you can use Fourth Down.</p>
        <button type="button" disabled={busy} onClick={() => act(() => controller.current.retry())}>Check approval</button>
      </>}
      {state.status === "error" && <>
        <p role="alert">{state.error}</p>
        <button type="button" disabled={busy} onClick={() => window.location.reload()}>Retry</button>
      </>}
      {state.status === "signedOut" && <>
        <h2>{resetPassword ? "Reset Password" : createAccount ? "Create Account" : "Sign In"}</h2>
        {resetPassword && <p>Enter your account's email and we'll send you a link to choose a new password.</p>}
        <form onSubmit={submit}>
          <label>Email<input name="email" type="email" autoComplete="email" required /></label>
          {!resetPassword && <label>{createAccount ? `Password (at least ${MIN_PASSWORD_LENGTH} characters)` : "Password"}<input name="password" type="password" minLength={createAccount ? MIN_PASSWORD_LENGTH : undefined}
            autoComplete={createAccount ? "new-password" : "current-password"} required /></label>}
          {createAccount && <GamblingNoticeForm embedded initialRegion={detectRegion()} />}
          <button className="primary" type="submit" disabled={busy}>
            {resetPassword ? "Email me a reset link" : createAccount ? "Create account" : "Sign in"}</button>
        </form>
        {!createAccount && !resetPassword && <button type="button" disabled={busy} onClick={() => {
          setResetPassword(true); setMessage(null); setActionError(null);
        }}>Forgot password?</button>}
        <button type="button" disabled={busy} onClick={() => {
          if (resetPassword) setResetPassword(false); else setCreateAccount(!createAccount);
          setMessage(null); setActionError(null);
        }}>{resetPassword ? "Back to sign in" : createAccount ? "Already have an account? Sign in" : "Create account"}</button>
      </>}
      {state.session && <button type="button" disabled={busy} onClick={() => act(() => controller.current.signOut())}>Sign out</button>}
      {message && <p role="status">{message}</p>}
      {actionError && <p role="alert">{actionError}</p>}
    </section>
  </main>;
}
