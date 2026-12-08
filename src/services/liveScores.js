// Live scores for games in progress, for display beside saved picks. The scores come from our
// own /api/nfl/schedule?results=1 (server-side feeds); saved picks are never changed by them.
import { getGameScore, getGameTeamCode, isFinalGame, normalizeResultTeam } from "./gameResults.js";

const LIVE_STATUS = /in[_ ]?progress|^in$|half|quarter|overtime|end of|delayed|suspended/i;
const QUARTERS = [["ot", "OT"], ["q4", "Q4"], ["q3", "Q3"], ["q2", "Q2"], ["q1", "Q1"]];
const PERIOD_WORDS = { "1st": "Q1", "2nd": "Q2", "3rd": "Q3", "4th": "Q4", OT: "OT" };
// A game this long after kickoff without a final result is treated as stale, not live.
export const LIVE_WINDOW_MS = 6 * 60 * 60 * 1000;

export function isLiveGame(game) {
  if (!game || isFinalGame(game)) return false;
  const state = String(game.status_state || "").toLowerCase();
  if (state === "in" || state === "in_progress") return true;
  return LIVE_STATUS.test(String(game.status || ""));
}

// "Q2 8:34", "Halftime", "End of Q3", "OT 2:10", or the quarter from the line score.
export function liveGameDetail(game) {
  const detail = String(game?.status_detail || "").trim();
  const clock = detail.match(/^(\d{1,2}:\d{2})\s*-\s*(1st|2nd|3rd|4th|OT)\b/i);
  if (clock) return `${PERIOD_WORDS[clock[2]] || PERIOD_WORDS[clock[2].toLowerCase()] || clock[2]} ${clock[1]}`;
  const end = detail.match(/^End of (1st|2nd|3rd|4th)/i);
  if (end) return `End of ${PERIOD_WORDS[end[1].toLowerCase()]}`;
  const status = String(game?.status || "");
  if (/half/i.test(detail) || /half/i.test(status)) return "Halftime";
  if (/overtime/i.test(detail)) return "OT";
  for (const [field, label] of QUARTERS) {
    if (game?.[`home_team_${field}`] != null || game?.[`visitor_team_${field}`] != null) return label;
  }
  return "Live";
}

export function liveKey(away, home) {
  const a = normalizeResultTeam(away);
  const h = normalizeResultTeam(home);
  return a && h ? `${a}:${h}` : null;
}

// Map "AWAY:HOME" -> { awayScore, homeScore, detail, live } for games under way or just finished.
export function liveScoreMap(games) {
  const map = new Map();
  for (const game of Array.isArray(games) ? games : []) {
    const final = isFinalGame(game);
    if (!final && !isLiveGame(game)) continue;
    const awayScore = getGameScore(game, "away");
    const homeScore = getGameScore(game, "home");
    const key = liveKey(getGameTeamCode(game, "away"), getGameTeamCode(game, "home"));
    if (!key || awayScore === null || homeScore === null) continue;
    map.set(key, { awayScore, homeScore, live: !final, detail: final ? "Final" : liveGameDetail(game) });
  }
  return map;
}

// "DAL 10–21 SEA · Q2 8:34"
export function liveScoreText(score, awayCode, homeCode) {
  return `${normalizeResultTeam(awayCode)} ${score.awayScore}–${score.homeScore} ${normalizeResultTeam(homeCode)} · ${score.detail}`;
}

// Poll only while a game on the page has kicked off and has no final result yet.
export function needsLiveScores(rows, now = Date.now()) {
  return (Array.isArray(rows) ? rows : []).some((row) => {
    if (row?.actualWinner) return false;
    const kickoff = Date.parse(row?.kickoff);
    return Number.isFinite(kickoff) && kickoff <= now && now - kickoff < LIVE_WINDOW_MS;
  });
}
