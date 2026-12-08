// Team news that has changed since a prediction was saved. Display only: the saved prediction
// is never changed. Compares the availability the prediction used (its saved personnel view)
// with the team's current injury report, for the players who matter most: the starting QB
// and the top of the depth chart at each skill position and kicker.

const KEY_ROLES = { QB: 1, RB: 1, WR: 3, TE: 1, K: 1 };
const UNAVAILABLE = new Set(["Out", "Doubtful", "IR", "PUP", "Suspended", "NFI", "Inactive"]);

export function currentStatus(player) {
  const raw = String(player?.injuryStatus || "").trim();
  if (!raw) return "Active";
  const key = raw.toLowerCase();
  if (key === "out") return "Out";
  if (key === "doubtful") return "Doubtful";
  if (key === "questionable") return "Questionable";
  if (key === "probable") return "Probable";
  if (["ir", "injured reserve", "injured_reserve"].includes(key)) return "IR";
  if (key === "pup") return "PUP";
  if (["sus", "suspended"].includes(key)) return "Suspended";
  if (key === "nfi") return "NFI";
  return raw;
}

const isKeyRole = (record) => {
  const limit = KEY_ROLES[record?.position];
  return Boolean(limit) && Number.isInteger(record.rank) && record.rank >= 1 && record.rank <= limit;
};
const severity = (status) => UNAVAILABLE.has(status) ? 2 : status === "Questionable" ? 1 : 0;

// savedView: the prediction's personnel view for one team. roster: /api/nfl/sleeper-players body.
export function teamNewsChanges(savedView, roster) {
  const live = new Map(Object.values(roster?.groups || {}).flat()
    .filter((player) => player?.gsisId).map((player) => [String(player.gsisId), player]));
  if (!savedView?.players?.length || !live.size) return [];
  const changes = [];
  for (const record of savedView.players) {
    if (!isKeyRole(record)) continue;
    const player = live.get(String(record.canonicalId));
    if (!player) continue;
    const before = record.status || "Unknown";
    const now = currentStatus(player);
    const worse = severity(now) > severity(before);
    const back = severity(before) === 2 && severity(now) === 0;
    if (!worse && !back) continue;
    changes.push({ team: savedView.team, name: record.name || player.fullName, position: record.position,
      before, now, kind: back ? "returning" : severity(now) === 2 ? "out" : "doubt" });
  }
  const order = { out: 0, doubt: 1, returning: 2 };
  return changes.sort((a, b) => order[a.kind] - order[b.kind] || (a.position === "QB" ? -1 : b.position === "QB" ? 1 : 0));
}

export function teamNewsSentence(change, nick = (code) => code) {
  const who = `${change.name} (${nick(change.team)} ${change.position})`;
  if (change.kind === "returning") return `${who} was ${change.before.toLowerCase()} but is no longer on the injury report.`;
  return `${who} is now listed ${change.now === "IR" ? "on injured reserve" : change.now.toLowerCase()}${change.before === "Active" ? "" : ` (was ${change.before.toLowerCase()})`}.`;
}

// The same comparison on the server, between two saved personnel views: the one the pick was made
// with and the one from the late team-news run (api-lib/predictionNewsUpdates.js).
export function personnelViewChanges(savedView, newView) {
  const live = new Map((newView?.players || []).filter((p) => p?.canonicalId)
    .map((p) => [String(p.canonicalId), { gsisId: p.canonicalId, injuryStatus: viewStatus(p.status), fullName: p.name }]));
  return teamNewsChanges(savedView, { groups: { all: [...live.values()] } });
}

// A personnel view's status ("Active", "Unknown", "Out"...) as an injury report entry.
const viewStatus = (status) => (!status || status === "Active" || status === "Unknown" ? null : status);
