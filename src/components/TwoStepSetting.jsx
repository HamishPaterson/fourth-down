// Settings: placeholder for two-step sign-in (MFA). It does nothing yet and says so.
// To build it: Supabase auth.mfa enroll/challenge/verify here, a code step in AuthGate, and an
// "aal2" check in api-lib/authorization.js so the server insists on it too.
export default function TwoStepSetting() {
  return (
    <div className="push-alerts-setting two-step-setting">
      <div>
        <strong>Two-step sign-in</strong>
        <span>You'll be able to add a code from your phone on top of your password. It isn't available yet.</span>
      </div>
      <span className="coming-soon">Coming soon</span>
    </div>
  );
}
