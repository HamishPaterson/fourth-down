// Passwords for new accounts and resets. People signing in with an older, shorter password are not
// affected. Supabase enforces its own minimum too: Authentication > Sign In / Providers > Email.
export const MIN_PASSWORD_LENGTH = 10;

const TOO_COMMON = new Set(["password12", "password123", "password1234", "passwordpassword", "qwertyuiop", "1234567890",
  "12345678910", "fourthdown", "fourthdown1", "letmein123"]);

// Returns what is wrong with a new password, or null when it can be used.
export function passwordProblem(password, email = "") {
  const value = String(password || "");
  if (value.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters. A few random words works well.`;
  const lower = value.toLowerCase();
  const address = String(email || "").trim().toLowerCase();
  if (address && (lower === address || lower === address.split("@")[0])) return "Don't use your email address as your password.";
  if (TOO_COMMON.has(lower) || new Set(lower).size < 4) return "That password is too easy to guess. Choose another.";
  return null;
}
