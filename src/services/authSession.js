import { passwordProblem } from "./passwordRules.js";

// recovering: the page was opened from a password-reset email; the person must choose a new
// password before the app opens, even though Supabase has already signed them in.
export function createAuthSession(client, onChange, { recovering: openedFromResetLink = false } = {}) {
  let version = 0, stopped = false, session = null;
  let approvedUserId = null;
  let recovering = openedFromResetLink;
  const emit = (state) => {
    if (stopped) return;
    onChange(recovering && state.session && state.status !== "error" ? { ...state, status: "recovery" } : state);
  };
  async function resolve(nextSession) {
    const request = ++version;
    const alreadyApproved = Boolean(nextSession && approvedUserId === nextSession.user.id);
    session = nextSession;
    if (!alreadyApproved) approvedUserId = null;
    emit({ status: alreadyApproved ? "approved" : nextSession ? "loading" : "signedOut", session: nextSession });
    if (!nextSession) return;
    try {
      const { data, error } = await client.from("app_users")
        .select("user_id, approved").eq("user_id", nextSession.user.id).maybeSingle();
      if (error) throw new Error("Unable to verify account approval. Please retry.");
      if (stopped || request !== version) return;
      if (!data || data.user_id !== nextSession.user.id) {
        throw new Error("Your account approval record is not available yet. Please retry.");
      }
      approvedUserId = data.approved === true ? nextSession.user.id : null;
      emit({ status: data.approved === true ? "approved" : "pending", session: nextSession });
    } catch (error) {
      if (!stopped && request === version) {
        emit({ status: alreadyApproved ? "approved" : "error", session: nextSession, error: error.message });
      }
    }
  }
  return {
    start() {
      emit({ status: "loading", session: null });
      const { data: { subscription } } = client.auth.onAuthStateChange((event, next) => {
        if (event === "PASSWORD_RECOVERY") recovering = true;
        if (event === "SIGNED_OUT") recovering = false;
        // Do not await Supabase calls inside its auth callback.
        void resolve(event === "SIGNED_OUT" ? null : next);
      });
      const initialVersion = version;
      void client.auth.getSession().then(({ data, error }) => {
        if (stopped || version !== initialVersion) return;
        if (error) emit({ status: "error", session: null, error: "Unable to restore your session. Please retry." });
        else void resolve(data.session);
      }).catch(() => {
        if (!stopped && version === initialVersion) {
          emit({ status: "error", session: null, error: "Unable to restore your session. Please retry." });
        }
      });
      return () => { stopped = true; version++; subscription.unsubscribe(); };
    },
    retry() { return resolve(session); },
    deny(status) {
      version++;
      approvedUserId = null;
      if (status === 401) session = null;
      emit({ status: status === 401 ? "signedOut" : "pending", session });
    },
    async signIn(email, password) {
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
    },
    // metadata: preferences saved on the new account (the accepted gambling notice).
    async signUp(email, password, metadata = null) {
      const problem = passwordProblem(password, email);
      if (problem) throw new Error(problem);
      const { error } = await client.auth.signUp({ email, password, ...(metadata ? { options: { data: metadata } } : {}) });
      if (error) throw error;
      // Approval is exclusively the server-managed app_users value.
    },
    // Emails a reset link that comes back to redirectTo. Supabase answers the same whether or not
    // the address has an account, so this never reveals who has signed up.
    async requestPasswordReset(email, redirectTo) {
      const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) throw error;
    },
    // Sets the new password chosen after opening a reset link, then opens the app as usual.
    async setNewPassword(password) {
      const problem = passwordProblem(password, session?.user?.email);
      if (problem) throw new Error(problem);
      const { error } = await client.auth.updateUser({ password });
      if (error) throw error;
      recovering = false;
      await resolve(session);
    },
    // Saves preferences on the signed-in account, then re-reads the session.
    async updateMetadata(data) {
      const { data: result, error } = await client.auth.updateUser({ data });
      if (error) throw error;
      return result?.user || null;
    },
    async signOut() {
      const { error } = await client.auth.signOut();
      if (error) throw error;
      recovering = false;
      await resolve(null);
    },
  };
}
