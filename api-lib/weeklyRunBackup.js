// Backup for the weekly GitHub job. GitHub delays scheduled runs at busy times and can drop them
// altogether, so Vercel crons call this every two hours. From Tuesday 5:00 pm Brisbane (07:00 UTC) until
// Thursday 10:00 am Brisbane, if no "Weekly update" run has succeeded since Tuesday and none is
// running, it starts one, the same as pressing "Run workflow" with Publish ticked. That run stops
// early if the week is already published (only_if_unpublished), so it never redoes a good week.
//
// Off until GITHUB_DISPATCH_TOKEN is set in Vercel: a fine-grained GitHub token for this one
// repository with Actions read and write only. Server-only; never sent to the browser or logged.

export const WEEKLY_WORKFLOW = "weekly-update.yml";
export const DEFAULT_REPOSITORY = "HamishPaterson/fourth-down";
const WINDOW_MS = 48 * 60 * 60 * 1000 - 7 * 60 * 60 * 1000; // Tue 07:00 UTC to Thu 00:00 UTC
const ACTIVE = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);

// The most recent Tuesday 07:00 UTC at or before now.
export function weekRunStart(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 7));
  start.setUTCDate(start.getUTCDate() - ((now.getUTCDay() - 2 + 7) % 7));
  if (start > now) start.setUTCDate(start.getUTCDate() - 7);
  return start;
}

// ESPN's ratings and NFLverse's rosters can lag Monday night's game. Until Wednesday 10 am Brisbane
// (00:00 UTC) a run waits for them by failing and being retried; after that last week's stand in,
// because picks on slightly older ratings beat no picks before Thursday's lock.
export function standInAllowed(now = new Date()) {
  return now.getTime() - weekRunStart(now).getTime() >= 17 * 60 * 60 * 1000;
}

// The data is already published. Is there anything left to do? Only a run that finished made the picks.
export function publishedState(runs, now = new Date()) {
  const start = weekRunStart(now).getTime();
  return { data: true, done: (runs || []).some((run) => Date.parse(run.created_at) >= start && run.conclusion === "success") };
}

// runs: GitHub workflow runs created since weekRunStart(now).
export function backupDecision(runs, now = new Date()) {
  const start = weekRunStart(now);
  if (now.getTime() - start.getTime() >= WINDOW_MS) return { action: "none", reason: "outside the weekly window" };
  const recent = (runs || []).filter((run) => Date.parse(run.created_at) >= start.getTime());
  if (recent.some((run) => run.conclusion === "success")) return { action: "none", reason: "this week's run already succeeded" };
  if (recent.some((run) => ACTIVE.has(run.status))) return { action: "none", reason: "a run is already going" };
  return { action: "dispatch", reason: recent.length ? "this week's runs all failed" : "no run has started this week" };
}

export async function runWeeklyBackup({ env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const token = String(env.GITHUB_DISPATCH_TOKEN || "").trim();
  if (!token) return { status: "disabled" };
  const repository = String(env.WEEKLY_JOB_REPOSITORY || DEFAULT_REPOSITORY).trim();
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "fourth-down-weekly-backup" };
  const base = `https://api.github.com/repos/${repository}/actions/workflows/${WEEKLY_WORKFLOW}`;
  const since = weekRunStart(now).toISOString();
  const listed = await fetchImpl(`${base}/runs?per_page=50&created=${encodeURIComponent(`>=${since}`)}`, { headers });
  if (!listed.ok) throw new Error(`GitHub run list failed (${listed.status})`);
  const decision = backupDecision((await listed.json()).workflow_runs, now);
  if (decision.action !== "dispatch") return { status: "skipped", reason: decision.reason };
  const started = await fetchImpl(`${base}/dispatches`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main", inputs: { publish: "true", only_if_unpublished: "true" } }),
  });
  if (started.status !== 204) throw new Error(`GitHub did not start the run (${started.status})`);
  return { status: "started", reason: decision.reason };
}
