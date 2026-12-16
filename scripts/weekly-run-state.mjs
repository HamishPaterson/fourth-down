// Used when this week's data is already published: prints data=true, and done=true only if a run has
// also finished since Tuesday. Otherwise the odds and picks still have to be made.
import { WEEKLY_WORKFLOW, publishedState, weekRunStart } from "../api-lib/weeklyRunBackup.js";

const repository = process.argv[2];
if (!/^[\w.-]+\/[\w.-]+$/.test(repository || "")) throw new Error("repository required");
const now = new Date();
const since = encodeURIComponent(`>=${weekRunStart(now).toISOString()}`);
const response = await fetch(`https://api.github.com/repos/${repository}/actions/workflows/${WEEKLY_WORKFLOW}/runs?per_page=50&created=${since}`, {
  headers: { accept: "application/vnd.github+json", ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) },
  signal: AbortSignal.timeout(30000) });
if (!response.ok) throw new Error(`GitHub run list failed (${response.status})`);
const state = publishedState((await response.json()).workflow_runs, now);
console.log(`data=${state.data}\ndone=${state.done}`);
