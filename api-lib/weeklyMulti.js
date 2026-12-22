import { readStoredRows } from "./weekPredictionRows.js";
import { createClient } from "@supabase/supabase-js";
import { SNAPSHOT_MAX_AGE_MS } from "./oddsSnapshots.js";
import { isPlayerLeg, settleLockedLegs } from "./weeklyMultiSettlement.js";
import { findOddsForGame, resolveTeamCode } from "../src/services/oddsApi.js";
import { usableDecimalOdds } from "../src/services/oddsDisplay.js";
import { validateOddsEvents, canonicalQuoteMarket } from "../src/services/quoteValidation.js";
import { MULTI_LEG_RULE, selectBalancedLegs } from "./weeklyMultiValuePolicy.js";
import { createWeeklyMultiPreparationHandler } from "./weeklyMultiPreparation.js";
import { canonicalTeam, availableForPlayerBet, classifyPlayerAvailability } from "./personnelView.js";
import { snapshotAuthority } from "./weeklyLockProvenance.js";
import { savedPredictionRows } from "./weeklyMultiReadiness.js";
import { isCurrentModelIdentity } from "../src/services/modelIdentity.js";
import { appWeekOf, calendarWeekAt, isPlayoffWeek, multiLegCount, weekSpan } from "../src/services/seasonWeeks.js";

const BALLDONTLIE_GAMES_URL = "https://api.balldontlie.io/nfl/v1/games";
// Odds now come from once-a-day stored snapshots, so quote age is bounded by
// the snapshot freshness window instead of a live-fetch window.
const ODDS_MAX_AGE_MS = SNAPSHOT_MAX_AGE_MS;
const PREDICTION_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const RETRY_WINDOW_MS = 30 * 60 * 1000;
const SCHEDULE_REQUEST_TIMEOUT_MS = 3000;
const SCHEDULE_RETRY_DELAY_CAP_MS = 2500;
// Five legs in the regular season; in the playoffs as many as the round allows (seasonWeeks.js).
export { multiLegCount };
const START_PROBABILITY = 0.65;
const FLOOR_PROBABILITY = 0.55;
const PROBABILITY_STEP = 0.025;
// Retained for interpreting historical records, not an availability deadline.
export const WEEKLY_MULTI_TIME_ZONE = "Australia/Brisbane";
const TEAM_ALIASES = { WAS: "WSH", LA: "LAR", OAK: "LV", SD: "LAC", STL: "LAR" };

export function createWeeklyMultiClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Supabase server environment variables are missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

// The playoff rounds have no Thursday game: the Wild Card and Divisional rounds start on Saturday
// (US), the Conference round and the Super Bowl on Sunday. Their lock key is 00:00 UTC that day
// (10 am Brisbane), so the Multi locks from 8 am Brisbane on the morning of the first game, after
// Friday's final injury reports, as the regular season's lock follows Thursday's first report.
// The Super Bowl is two weeks after the Conference round, so its key is in the second week.
const DAY_MS = 24 * 60 * 60 * 1000;
const PLAYOFF_LOCK_DAY = { 19: 3, 20: 3, 21: 4, 22: 11 }; // days after the week's first Wednesday
export function playoffLockKey(week) {
  const days = PLAYOFF_LOCK_DAY[Number(week)];
  if (days === undefined) return null;
  // The week starts Tuesday 07:00 UTC; 17 hours later is Wednesday 00:00 UTC.
  return weekSpan(Number(week)).start + 17 * 60 * 60 * 1000 + days * DAY_MS;
}

export function getLockCycle(now = new Date()) {
  const week = calendarWeekAt(now.getTime());
  if (isPlayoffWeek(week)) {
    const target = playoffLockKey(week);
    const previous = playoffLockKey(week - 1) ?? thursdayLockCycle(new Date(weekSpan(week).start - 1)).targetLockAt;
    return { lockAt: now.getTime() >= target ? target : previous, targetLockAt: target, eligible: true, placeholder: false };
  }
  return thursdayLockCycle(now);
}

function thursdayLockCycle(now) {
  const mostRecentThursday = getMostRecentThursday(now);
  const nextThursday = mostRecentThursday + 7 * 24 * 60 * 60 * 1000;
  // Same rollover as the rest of the app: Tuesday 5pm Brisbane (07:00 UTC).
  const rollover = mostRecentThursday + 5 * 24 * 60 * 60 * 1000 + 7 * 60 * 60 * 1000;
  // Keep the legacy Thursday storage key.
  // The key is not a lock deadline: this week is eligible immediately.
  const lockAt = now.getTime() >= rollover ? nextThursday : mostRecentThursday;
  return {
    lockAt: mostRecentThursday,
    targetLockAt: lockAt,
    eligible: true,
    placeholder: false,
  };
}

export function getDisplayLockCycle(now = new Date()) {
  const cycle = getLockCycle(now);
  return { ...cycle, lockAt: cycle.targetLockAt };
}

export async function resolveLockWeekContext(now = new Date(), { allowBeforeLock = false, fetchGames = fetchScheduleGamesForWindow } = {}) {
  const cycle = getLockCycle(now);
  const lockAt = cycle.targetLockAt;
  let context;
  try {
    context = await resolveScheduleWeek(lockAt, fetchGames);
  } catch (error) {
    context = {
      available: false,
      lockAt: new Date(lockAt).toISOString(),
      deadlineAt: new Date(lockAt + RETRY_WINDOW_MS).toISOString(),
      reason: getScheduleFailureReason(error),
    };
  }
  return {
    ...context,
    eligible: cycle.eligible,
    notYetLocked: false,
    dryRunTarget: allowBeforeLock ? new Date(lockAt).toISOString() : undefined,
  };
}

export async function resolveDisplayWeekContext(now = new Date(), { fetchGames = fetchScheduleGamesForWindow } = {}) {
  const cycle = getDisplayLockCycle(now);
  let context;
  try {
    context = await resolveScheduleWeek(cycle.lockAt, fetchGames);
  } catch (error) {
    context = {
      available: false,
      lockAt: new Date(cycle.lockAt).toISOString(),
      deadlineAt: new Date(cycle.lockAt + RETRY_WINDOW_MS).toISOString(),
      reason: getScheduleFailureReason(error),
    };
  }
  return {
    ...context,
    placeholder: context.available && cycle.placeholder,
    notReady: !context.available,
  };
}

function getScheduleFailureReason(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message === "schedule provider rate limited"
    ? message
    : `Schedule data is unavailable: ${message}`;
}

function getMostRecentThursday(now) {
  const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysSinceThursday = (now.getUTCDay() - 4 + 7) % 7;
  const thursday = dayStart - daysSinceThursday * 24 * 60 * 60 * 1000;
  return now.getTime() < thursday ? thursday - 7 * 24 * 60 * 60 * 1000 : thursday;
}

async function resolveScheduleWeek(lockAt, fetchGames = fetchScheduleGamesForWindow) {
  const end = lockAt + 7 * 24 * 60 * 60 * 1000;
  const games = await fetchGames(lockAt, end);
  const inWindow = games.filter((game) => {
    const kickoff = new Date(game.date).getTime();
    return appWeekOf(game) !== null && Number.isFinite(kickoff) && kickoff >= lockAt && kickoff < end;
  }).map((game) => ({ ...game, week: appWeekOf(game) }));
  const weeks = new Map();
  for (const game of inWindow) {
    const season = Number(game.season);
    const week = Number(game.week);
    if (Number.isInteger(season) && Number.isInteger(week)) weeks.set(`${season}:${week}`, { season, week });
  }
  if (weeks.size !== 1) {
    return {
      available: false,
      lockAt: new Date(lockAt).toISOString(),
      deadlineAt: new Date(lockAt + RETRY_WINDOW_MS).toISOString(),
      reason: weeks.size ? "Schedule interval maps to more than one NFL week" : "No season schedule games found in the active lock interval",
    };
  }
  const { season, week } = [...weeks.values()][0];
  const firstKickoff = Math.min(...inWindow
    .filter((game) => Number(game.season) === season && Number(game.week) === week)
    .map((game) => new Date(game.date).getTime()));
  return {
    available: true,
    season,
    week,
    firstKickoffAt: new Date(firstKickoff).toISOString(),
    lockAt: new Date(lockAt).toISOString(),
    deadlineAt: new Date(lockAt + RETRY_WINDOW_MS).toISOString(),
    retryDeadline: lockAt + RETRY_WINDOW_MS,
    games: inWindow.filter((game) => Number(game.season) === season && Number(game.week) === week),
  };
}

export async function fetchScheduleGamesForWindow(lockAt, end, {
  fetchImpl = fetch,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
} = {}) {
  const apiKey = process.env.BALLDONTLIE_API_KEY;
  if (!apiKey) throw new Error("BALLDONTLIE_API_KEY is not configured for weekly lock week resolution");
  const games = [];
  let cursor = null;
  let retriedRateLimit = false;
  const params = new URLSearchParams({ per_page: "100" });
  for (let day = Date.UTC(new Date(lockAt).getUTCFullYear(), new Date(lockAt).getUTCMonth(), new Date(lockAt).getUTCDate()); day < end; day += 24 * 60 * 60 * 1000) {
    params.append("dates[]", new Date(day).toISOString().slice(0, 10));
  }
  do {
    if (cursor !== null) params.set("cursor", String(cursor));
    let response;
    let text;
    while (true) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), SCHEDULE_REQUEST_TIMEOUT_MS);
      try {
        response = await fetchImpl(`${BALLDONTLIE_GAMES_URL}?${params.toString()}`, {
          signal: controller.signal,
          cache: "no-store",
          headers: { Authorization: apiKey, Accept: "application/json" },
        });
        text = await response.text();
      } finally {
        clearTimeout(timeout);
      }
      if (response.ok) break;
      if (response.status === 429 && !retriedRateLimit) {
        const delay = getRetryAfterDelay(response.headers?.get?.("Retry-After"), Date.now());
        await sleep(Math.min(delay, SCHEDULE_RETRY_DELAY_CAP_MS));
        retriedRateLimit = true;
        continue;
      }
      if (response.status === 429) throw new Error("schedule provider rate limited");
      let errorBody;
      try {
        errorBody = text ? JSON.parse(text) : {};
      } catch {
        errorBody = null;
      }
      throw new Error(errorBody?.error?.message || errorBody?.error || `Schedule request failed (${response.status})`);
    }
    let body;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      throw new Error("Schedule provider returned invalid JSON");
    }
    games.push(...(Array.isArray(body.data) ? body.data : []));
    cursor = body.meta?.next_cursor ?? null;
  } while (cursor !== null);
  return games;
}

function getRetryAfterDelay(value, now) {
  if (!value) return SCHEDULE_RETRY_DELAY_CAP_MS;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = new Date(value).getTime();
  return Number.isFinite(date) ? Math.max(0, date - now) : SCHEDULE_RETRY_DELAY_CAP_MS;
}

export function predictionSnapshotsForWeek(rows, context, now = new Date()) {
  return (rows || []).map((row) => ({
    ...(row?.data_quality?.snapshot || {}),
    season: row?.season ?? row?.data_quality?.snapshot?.season,
    week: row?.week ?? row?.data_quality?.snapshot?.week,
    kickoff: row?.kickoff ?? row?.data_quality?.snapshot?.kickoff,
    awayCode: row?.away_code ?? row?.data_quality?.snapshot?.awayCode,
    homeCode: row?.home_code ?? row?.data_quality?.snapshot?.homeCode,
    fourthDownPick: row?.fourth_down_pick ?? row?.data_quality?.snapshot?.fourthDownPick,
    fourthDownAwayScore: row?.predicted_away_score ?? row?.data_quality?.snapshot?.fourthDownAwayScore,
    fourthDownHomeScore: row?.predicted_home_score ?? row?.data_quality?.snapshot?.fourthDownHomeScore,
    fourthDownAwayWinProbability: row?.away_win_probability ?? row?.data_quality?.snapshot?.fourthDownAwayWinProbability,
    fourthDownHomeWinProbability: row?.home_win_probability ?? row?.data_quality?.snapshot?.fourthDownHomeWinProbability,
    modelVersion: row?.model_version ?? row?.data_quality?.snapshot?.modelVersion,
    snapshotAt: row?.data_quality?.snapshot?.snapshotAt ?? row?.updated_at ?? row?.created_at,
  }))
    .filter((snapshot) => isFreshPrediction(snapshot, context, now));
}

function isFreshPrediction(snapshot, context, now) {
  if (!snapshot || Number(snapshot.season) !== context.season || Number(snapshot.week) !== context.week) return false;
  if (snapshot.source === "full-model-error") return false;
  const modelVersion = snapshot.modelVersion ?? snapshot.dataQuality?.modelVersion;
  const modelKey = snapshot.modelKey ?? snapshot.dataQuality?.modelKey;
  if (!isCurrentModelIdentity(modelVersion, modelKey)) return false;
  const payload = snapshot.predictionPayload ?? snapshot.dataQuality?.predictionPayload;
  const bestBets = snapshot.bestBets ?? snapshot.dataQuality?.bestBetsPayload;
  const dataQuality = snapshot.dataQuality;
  if (!payload || !bestBets || !dataQuality || dataQuality?.sources?.odds?.available !== true) return false;
  if (!snapshot.fourthDownPick || !Number.isFinite(Number(snapshot.fourthDownAwayScore)) || !Number.isFinite(Number(snapshot.fourthDownHomeScore))) return false;
  if (!Number.isFinite(Number(snapshot.fourthDownAwayWinProbability)) || !Number.isFinite(Number(snapshot.fourthDownHomeWinProbability))) return false;
  const generatedAt = new Date(snapshot.generatedAt || snapshot.snapshotAt || 0).getTime();
  const kickoff = new Date(snapshot.kickoff || 0).getTime();
  const age = now.getTime() - generatedAt;
  return Number.isFinite(generatedAt) && age >= -60000 && age <= PREDICTION_MAX_AGE_MS &&
    Number.isFinite(kickoff) && kickoff > now.getTime();
}

function personnelCandidateEligible(snapshot, candidate, now) {
  if (!isPlayerLeg(candidate)) return true;
  const id = candidate.personnelId || candidate.playerId;
  const team = canonicalTeam(candidate.playerTeam || candidate.teamCode || "");
  if (!id || !team) return false;
  const away = canonicalTeam(snapshot?.awayCode);
  const home = canonicalTeam(snapshot?.homeCode);
  if (team !== away && team !== home) return false;
  const view = snapshot?.personnelViews?.[team === away ? "away" : "home"];
  const record = view?.players?.find((player) => player.canonicalId === String(id));
  if (record?.position === "QB" && view?.quarterback?.conflict && !view.quarterback.resolved) return false;
  return Boolean(canonicalTeam(view?.team) === team && record?.statusKnown && record.propEligible === true &&
    record.projectedAvailable && record.eligibleBeforeCutoff && !record.identityConflict && !record.sourceConflict &&
    availableForPlayerBet(record, { observedAt: now.toISOString() }));
}

function candidatePersonnelAssessment(snapshot, candidate, now) {
  if (!isPlayerLeg(candidate)) return { identityState: "NOT_APPLICABLE", availabilityState: "NOT_APPLICABLE" };
  const id = candidate.personnelId || candidate.playerId;
  const team = canonicalTeam(candidate.playerTeam || candidate.teamCode || "");
  const view = team === canonicalTeam(snapshot.awayCode) ? snapshot.personnelViews?.away :
    team === canonicalTeam(snapshot.homeCode) ? snapshot.personnelViews?.home : null;
  const player = id && view?.players?.find((row) => row.canonicalId === String(id));
  return {
    identityState: player && !player.identityConflict && !player.sourceConflict ? "MATCHED" : "UNRESOLVED",
    availabilityState: !id ? "UNKNOWN_IDENTITY" : classifyPlayerAvailability(player || { inLineup: false },
      { sourceAvailable: Boolean(view), observedAt: now.toISOString() }),
  };
}

// Our top touchdown scorer for a game as a Multi leg: only a strong pick with a live, validated price.
export function tdLegFromModelPick(pick) {
  if (pick?.source !== "model-only" || !pick.modelPickEligible || !pick.playerName || !pick.quoteId) return null;
  if (!(Number(pick.decimalOdds) > 1) || !(Number(pick.modelProbability) >= MULTI_LEG_RULE.anytimeTdMinimumChance)) return null;
  return { ...pick, market: "Anytime touchdown", category: "Anytime touchdowns", rawMarketType: "player_anytime_td",
    selection: `${pick.playerName} anytime TD`, line: null, tdModel: true };
}

export function buildWeeklyMultiSelection(snapshots, oddsPayload, context, now = new Date()) {
  const legCount = multiLegCount(context.week);
  const reasonCounts = { stalePrediction: 0, staleOdds: 0, fallbackOdds: 0, invalidCandidates: 0, personnelExcluded: 0 };
  const candidateDiagnostics = [];
  const reject = (snapshot, bet, reasons) => candidateDiagnostics.push({
    predictionId: snapshot.id || null, candidateId: candidateIdentity({ ...bet,
      matchupKey: `${context.season}:${context.week}:${snapshot.awayCode}:${snapshot.homeCode}` }),
    market: canonicalQuoteMarket(bet.market), quoteId: bet.quoteId || null,
    ...candidatePersonnelAssessment(snapshot, bet, now), reasons, eligible: false,
  });
  const candidates = [];
  const quoteAudit = validateOddsEvents(Array.isArray(oddsPayload?.events) ? oddsPayload.events : [], { now });
  const oddsEvents = quoteAudit.events;
  for (const snapshot of snapshots || []) {
    const predictionReasons = isCurrentModelIdentity(snapshot?.modelVersion, snapshot?.modelKey) ? [] : ["WRONG_MODEL"];
    if (predictionReasons.length) {
      reasonCounts.stalePrediction += 1;
      for (const bet of snapshot.bestBets?.candidates || snapshot.bestBets?.recommendations || []) {
        reject(snapshot, bet, predictionReasons);
      }
      continue;
    }
    const bestBetsPayload = snapshot.bestBets || snapshot.dataQuality?.bestBetsPayload;
    const scorer = bestBetsPayload?.anytimeTdScorer;
    if (scorer?.source === "model-only" && !personnelCandidateEligible(snapshot, scorer, now)) {
      reasonCounts.personnelExcluded += 1;
    }
    const event = findOddsForGame(oddsEvents, snapshot);
    if (!event || isFallbackEvent(event)) {
      reasonCounts.fallbackOdds += 1;
      for (const bet of bestBetsPayload?.candidates || bestBetsPayload?.recommendations || []) {
        reject(snapshot, bet, ["EVENT_MISSING_OR_FALLBACK"]);
      }
      continue;
    }
    const bets = [...(bestBetsPayload?.candidates || bestBetsPayload?.recommendations || [])];
    if (scorer?.source === "priced-market") bets.push(scorer);
    else {
      const tdLeg = tdLegFromModelPick(bestBetsPayload?.anytimeTdModelPick);
      if (tdLeg) bets.push(tdLeg);
    }
    for (const bet of bets) {
      if (context.holdPlayerProps && isPlayerLeg(bet)) {
        reasonCounts.invalidCandidates += 1;
        reject(snapshot, bet, ["PLAYER_PROPS_HELD"]);
        continue;
      }
      if (context.modelledPropsOnly && isPlayerLeg(bet) && !bet.propModel && !bet.tdModel) {
        reasonCounts.invalidCandidates += 1;
        reject(snapshot, bet, ["PLAYER_PROP_NOT_MODELLED"]);
        continue;
      }
      if (context.requireSnapshotEvidence && isPlayerLeg(bet) &&
          (!Number.isFinite(bet.roleConfidence) || bet.roleConfidence < .55 || bet.roleConfidence > 1)) {
        reasonCounts.personnelExcluded += 1;
        reject(snapshot, bet, ["ROLE_CONFIDENCE_INSUFFICIENT"]);
        continue;
      }
      if (!personnelCandidateEligible(snapshot, bet, now)) {
        reasonCounts.personnelExcluded += 1;
        reject(snapshot, bet, ["PERSONNEL_INELIGIBLE"]);
        continue;
      }
      if (bet.quoteValidation?.status === "quarantined") {
        reasonCounts.invalidCandidates += 1;
        reject(snapshot, bet, ["QUOTE_QUARANTINED"]);
        continue;
      }

      const decimalOdds = getDecimalOddsValue(bet);
      const modelProbability = Number(bet.modelProbability);
      const quoteTime = new Date(bet.updatedAt || 0).getTime();
      if (!Number.isFinite(quoteTime) || quoteTime <= 0 || now.getTime() - quoteTime > ODDS_MAX_AGE_MS ||
          quoteTime > Math.min(now.getTime(), Date.parse(context.lockAt))) {
        reasonCounts.staleOdds += 1;
        reject(snapshot, bet, [quoteTime > Date.parse(context.lockAt) ? "POST_LOCK_QUOTE" :
          quoteTime > now.getTime() ? "FUTURE_QUOTE" : "QUOTE_STALE_OR_MISSING_TIME"]);
        continue;
      }
      const matchedQuote = currentBookQuote(event, bet, now, context);
      if (!Number.isFinite(decimalOdds) || decimalOdds <= 1 || !Number.isFinite(modelProbability) || modelProbability < 0 || modelProbability > 1 ||
        !bet.selection || !bet.market || !matchedQuote) {
        reasonCounts.invalidCandidates += 1;
        reject(snapshot, bet, ["EXACT_CURRENT_QUOTE_NOT_FOUND"]);
        continue;
      }
      const impliedProbability = 1 / decimalOdds;
      const edge = modelProbability - impliedProbability;
      if (!Number.isFinite(edge) || edge <= 0) {
        reject(snapshot, bet, ["NON_POSITIVE_EDGE"]);
        continue;
      }
      candidateDiagnostics.push({
        predictionId: snapshot.id, candidateId: candidateIdentity({ ...bet,
          matchupKey: `${context.season}:${context.week}:${snapshot.awayCode}:${snapshot.homeCode}` }),
        market: canonicalQuoteMarket(bet.market), quoteId: bet.quoteId || null,
        ...candidatePersonnelAssessment(snapshot, bet, now),
        eligible: modelProbability >= FLOOR_PROBABILITY,
        reasons: modelProbability >= FLOOR_PROBABILITY ? [] : ["PROBABILITY_BELOW_FLOOR"],
      });
      candidates.push({
        ...bet,
        predictionId: snapshot.id,
        provider: matchedQuote.quoteSource?.provider || "SharpAPI",
        marketFamily: weeklyMultiMarketFamily(bet),
        decimalOdds,
        modelProbability,
        impliedProbability,
        edge,
        expectedValue: modelProbability * decimalOdds - 1,
        awayCode: snapshot.awayCode,
        homeCode: snapshot.homeCode,
        matchup: `${snapshot.awayCode} at ${snapshot.homeCode}`,
        matchupKey: `${context.season}:${context.week}:${snapshot.awayCode}:${snapshot.homeCode}`,
        kickoff: snapshot.kickoff,
        oddsUpdatedAt: new Date(quoteTime).toISOString(),
      });
    }
  }

  candidates.sort(compareCandidates);
  const uniqueOffers = new Map();
  for (const candidate of candidates) {
    const key = candidateIdentity(candidate);
    if (!uniqueOffers.has(key)) uniqueOffers.set(key, candidate);
  }
  const ranked = [...uniqueOffers.values()].sort(compareCandidates);
  let threshold = START_PROBABILITY;
  let distinctMatchups = [];
  while (true) {
    const byMatchup = new Map();
    const families = new Set();
    const eligible = ranked.filter((candidate) => candidate.modelProbability >= threshold);
    for (const phase of ["priced", "model-only"]) {
      for (const candidate of eligible) {
        if (Boolean(candidate.modelOnly) !== (phase === "model-only")) continue;
        const family = candidate.marketFamily;
        if (byMatchup.size >= legCount || byMatchup.has(candidate.matchupKey)) continue;
        if (family === "anytime-td" && families.has(family)) continue;
        byMatchup.set(candidate.matchupKey, candidate);
        families.add(family);
      }
    }
    distinctMatchups = [...byMatchup.values()].sort(compareCandidates);
    if (distinctMatchups.length >= legCount || threshold <= FLOOR_PROBABILITY) break;
    threshold = Math.max(FLOOR_PROBABILITY, Math.round((threshold - PROBABILITY_STEP) * 10000) / 10000);
  }
  if (context.valuePolicy) {
    const balanced = selectBalancedLegs(ranked, legCount);
    distinctMatchups = balanced.legs;
    threshold = balanced.threshold;
  }
  const legs = distinctMatchups.slice(0, legCount);
  const oddsTimes = legs.filter((leg) => leg.oddsUpdatedAt).map((leg) => new Date(leg.oddsUpdatedAt).getTime()).filter(Number.isFinite);
  const oddsUpdatedAt = oddsTimes.length ? new Date(Math.min(...oddsTimes)).toISOString() : null;
  const oddsLate = now.getTime() > new Date(context.lockAt).getTime() + 15 * 60 * 1000;
  return {
    legs,
    threshold,
    complete: legCount > 0 && legs.length === legCount,
    partial: legs.length < legCount,
    oddsUpdatedAt,
    oddsCacheStatus: oddsPayload?.cacheStatus || "unavailable",
    oddsRefreshedAt: oddsPayload?.refreshedAt || null,
    oddsLate,
    reasonCounts,
    candidateDiagnostics,
    eligibleCandidates: ranked.filter((candidate) => candidate.modelProbability >= FLOOR_PROBABILITY),
    quarantinedOffers: quoteAudit.quarantined,
    candidateCounts: Object.fromEntries([...new Set(ranked.map((candidate) => candidate.marketFamily))].sort()
      .map((family) => [family, ranked.filter((candidate) => candidate.marketFamily === family && candidate.modelProbability >= FLOOR_PROBABILITY).length])),
  };
}

export function isFreshOddsPayload(payload) {
  return Boolean(payload && ["fresh", "memory-hit"].includes(payload.cacheStatus) && Array.isArray(payload.events));
}

export function lockIsPastDeadline(context, now = new Date()) {
  return now.getTime() >= context.retryDeadline;
}

export function isGeneratedLate(context, now = new Date()) {
  return now.getTime() > new Date(context.lockAt).getTime() + 15 * 60 * 1000;
}

export function makeWeeklyMultiRecord(selection, context, now = new Date(), reason = null) {
  return {
    season: context.season,
    week: context.week,
    lock_at: context.lockAt,
    locked_at: now.toISOString(),
    legs: selection.legs,
    model_probability_threshold: selection.threshold,
    status: selection.complete ? "locked" : "partial",
    partial: !selection.complete,
    generated_late: false,
    odds_late: selection.oddsLate,
    odds_updated_at: selection.oddsUpdatedAt,
    odds_refreshed_at: selection.oddsRefreshedAt,
    odds_cache_status: selection.oddsCacheStatus,
    reason,
    reason_counts: selection.reasonCounts,
  };
}

// Both URLs read stored Supabase snapshots; neither can reach SharpAPI.
export function getStoredOddsUrls(request) {
  const deploymentHost = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  const requestHost = request?.headers?.["x-forwarded-host"] || request?.headers?.host;
  const host = deploymentHost || requestHost;
  if (!host) throw new Error("Could not determine the deployment host for stored odds");
  const hostname = String(host).replace(/^https?:\/\//, "").replace(/\/$/, "");
  const protocol = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(hostname) ? "http" : "https";
  const base = `${protocol}://${hostname}/api/nfl/odds`;
  return { core: base, props: `${base}?props=1&source=snapshot` };
}

const STATUS_ORDER = ["fresh", "stale-fallback", "partial", "unavailable"];

// Combined payload is only "fresh" when both stored sets are fresh.
export function mergeStoredOdds(core, props) {
  const statuses = [core?.cacheStatus || "unavailable", props?.cacheStatus || "unavailable"];
  const cacheStatus = STATUS_ORDER[Math.max(...statuses.map((status) => Math.max(0, STATUS_ORDER.indexOf(status))))];
  const events = (core?.events || []).map((event) => ({ ...event, bookmakers: (event.bookmakers || []).map((book) => ({ ...book, markets: [...(book.markets || [])] })) }));
  for (const propEvent of props?.events || []) {
    const target = findOddsForGame(events, {
      away: propEvent.away_team_code || propEvent.away_team,
      home: propEvent.home_team_code || propEvent.home_team,
      kickoff: propEvent.commence_time,
    });
    if (!target) continue;
    for (const propBook of propEvent.bookmakers || []) {
      const book = target.bookmakers.find((candidate) => candidate.key === propBook.key);
      if (book) book.markets.push(...(propBook.markets || []));
      else target.bookmakers.push({ ...propBook, markets: [...(propBook.markets || [])] });
    }
  }
  const refreshed = [core?.refreshedAt, props?.refreshedAt].filter(Boolean).sort();
  return { events, cacheStatus, refreshedAt: refreshed[0] || null,
    markets: [...(core?.markets || []), ...(props?.markets || [])],
    partialMarkets: [...new Set([...(core?.partialMarkets || []), ...(props?.partialMarkets || [])])],
  };
}

export function secureBearerMatches(header, secret) {
  if (!secret || typeof header !== "string") return false;
  const supplied = header.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!supplied || supplied.length !== secret.length) return false;
  let difference = 0;
  for (let index = 0; index < secret.length; index += 1) difference |= supplied.charCodeAt(index) ^ secret.charCodeAt(index);
  return difference === 0;
}

export function candidateIdentity(candidate) {
  return [candidate.matchupKey, String(candidate.market).trim().toLowerCase(), String(candidate.selection).trim().toLowerCase(), String(candidate.line ?? candidate.point ?? candidate.handicap ?? "").trim()].join(":");
}

function compareCandidates(first, second) {
  const firstPriced = Number.isFinite(first.expectedValue);
  if (firstPriced !== Number.isFinite(second.expectedValue)) return firstPriced ? -1 : 1;
  const tie = () => {
    const key = (candidate) => `${candidateIdentity(candidate)}:${normalizeText(candidate.sportsbook)}:${candidate.oddsUpdatedAt || ""}`;
    const a = key(first), b = key(second);
    return a < b ? -1 : a > b ? 1 : 0;
  };
  if (!firstPriced) return second.modelProbability - first.modelProbability || tie();
  return second.expectedValue - first.expectedValue || second.edge - first.edge || second.modelProbability - first.modelProbability || tie();
}

function getDecimalOddsValue(bet) {
  return usableDecimalOdds(bet?.decimalOdds, bet?.price);
}

function isFallbackEvent(event) {
  const markers = [event?.id, event?.fallbackSource, event?.fallbackReason, event?.cacheStatus, event?.warning]
    .filter(Boolean).join(" ").toLowerCase();
  return /(fallback|placeholder|stale|unavailable|published consensus)/.test(markers);
}

function currentBookQuote(event, bet, now, context) {
  if (!bet.sportsbook || /(fallback|placeholder|publishedconsensus|^market$)/.test(normalizeText(bet.sportsbook))) return null;
  const marketName = String(bet.market || "").toLowerCase();
  const bookmaker = (event.bookmakers || []).find((book) => [book?.title, book?.name, book?.key]
    .some((value) => normalizeText(value) === normalizeText(bet.sportsbook)));
  if (!bookmaker) return null;
  const markets = Array.isArray(bookmaker.markets) ? bookmaker.markets : [];
  const matches = markets.filter((market) => marketLabelMatches(market.key, marketName));
  if (!matches.length) return null;
  const selection = normalizeText(bet.selection);
  const suppliedLine = bet.line ?? bet.point ?? bet.handicap;
  const line = suppliedLine === null || suppliedLine === undefined ? null : Number(suppliedLine);
  for (const market of matches) for (const outcome of market.outcomes || []) {
    const matchesOutcome = () => {
    if (outcome.quoteValidation?.status !== "validated" || outcome.quoteSource?.rolloverFallback === true) return false;
    const timestamp = outcome.quoteSource?.timestamp || outcome.updatedAt || market.last_update || bookmaker.last_update;
    const time = Date.parse(timestamp);
    if (!Number.isFinite(time) || time > Date.parse(context.lockAt) || time > now.getTime() + 60000 ||
        now.getTime() - time > ODDS_MAX_AGE_MS ||
        time !== Date.parse(bet.updatedAt)) return false;
    const fetchedAt = Date.parse(outcome.quoteSource?.fetchedAt);
    if (context.requireSnapshotEvidence && (!outcome.quoteSource?.id ||
        !Number.isFinite(fetchedAt) || fetchedAt > now.getTime() || !bet.quoteId)) return false;
    if (Number.isFinite(fetchedAt) && fetchedAt > Date.parse(context.lockAt)) return false;
    if (bet.quoteId && outcome.quoteSource?.id !== bet.quoteId) return false;
    if (bet.price !== null && bet.price !== undefined && bet.price !== "" &&
        (!Number.isFinite(Number(bet.price)) || Number(bet.price) !== Number(outcome.price))) return false;
    const name = normalizeText(outcome.name || outcome.selection || "");
    const point = outcome.point ?? outcome.line;
    const isTeamMarket = ["moneyline", "spread"].includes(canonicalMarketKey(bet.market));
    const player = isTeamMarket ? "" : normalizeText(outcome.playerName || outcome.description || "");
    const tdMarket = canonicalMarketKey(bet.market) === "anytimeTd";
    const bare = (text) => text.replace(/(jr|sr|ii|iii|iv|v)$/, "");
    const playerMatch = player && (selection.startsWith(player + name) || (tdMarket && ["yes", "anytime", ""].includes(name) &&
      bare(selection.replace(/anytime(td|touchdown)$/, "")) === bare(player)));
    const selectionMatch = isTeamMarket ? resolveTeamCode(outcome.name) === resolveTeamCode(bet.teamCode || bet.selection.split(" ")[0])
      : player ? playerMatch : name && (name === selection || selection.startsWith(name));
    const decimal = usableDecimalOdds(null, outcome.price);
    const matchingPrice = decimal !== null && Math.abs(decimal - getDecimalOddsValue(bet)) <= .0051;
    return selectionMatch && matchingPrice && (line === null || Number(point) === line);
    };
    if (matchesOutcome()) return outcome;
  }
  return null;
}

function marketLabelMatches(key, label) {
  return canonicalMarketKey(key) === canonicalMarketKey(label);
}

export function canonicalMarketKey(value) {
  const text = normalizeText(value);
  const groups = {
    moneyline: ["moneyline", "h2h"],
    spread: ["spread", "spreads", "pointspread"],
    total: ["total", "totals", "totalpoints", "gametotal"],
    passingYards: ["passingyards", "playerpassyds", "playerpassingyards"],
    passingAttempts: ["passingattempts", "playerpassattempts", "playerpassingattempts"],
    passingTouchdowns: ["passingtouchdowns", "playerpasstds", "playerpassingtouchdowns"],
    completions: ["completions", "playercompletions", "playerpassingcompletions"],
    rushingYards: ["rushingyards", "playerrushyds", "playerrushingyards"],
    rushingAttempts: ["rushingattempts", "playerrushattempts", "playerrushingattempts"],
    receivingYards: ["receivingyards", "playerreceptionyds", "playerreceivingyards"],
    receptions: ["receptions", "playerreceptions"],
    rushReceivingYards: ["rushreceivingyards", "playerrushreceptionyds", "playerrushingreceivingyards"],
    anytimeTd: ["anytimetouchdown", "anytimetouchdowns", "anytimetd", "anytimetdscorer", "playeranytimetd"],
  };
  return Object.entries(groups).find(([, names]) => names.includes(text))?.[0] || text;
}

export function weeklyMultiMarketFamily(bet) {
  const key = canonicalMarketKey(bet.market);
  if (key === "anytimeTd") return "anytime-td";
  if (["moneyline", "spread", "total"].includes(key)) return key;
  if (["passingYards", "passingAttempts", "passingTouchdowns", "completions"].includes(key)) return "passing-props";
  if (["rushingYards", "rushingAttempts"].includes(key)) return "rushing-props";
  if (["receivingYards", "receptions", "rushReceivingYards"].includes(key)) return "receiving-props";
  return "other";
}

function normalizeCode(value) {
  const text = normalizeText(value);
  const aliases = {
    ...Object.fromEntries(Object.entries(TEAM_ALIASES).map(([alias, code]) => [alias.toLowerCase(), code])),
    arizona: "ARI", arizonacardinals: "ARI", atlanta: "ATL", atlantafalcons: "ATL", baltimore: "BAL", baltimoreravens: "BAL",
    buffalo: "BUF", buffalobills: "BUF", carolina: "CAR", carolinapanthers: "CAR", chicago: "CHI", chicagobears: "CHI",
    cincinnati: "CIN", cincinnatibengals: "CIN", cleveland: "CLE", clevelandbrowns: "CLE", dallas: "DAL", dallascowboys: "DAL",
    denver: "DEN", denverbroncos: "DEN", detroit: "DET", detroitlions: "DET", greenbay: "GB", greenbaypackers: "GB",
    houston: "HOU", houstontexans: "HOU", indianapolis: "IND", indianapoliscolts: "IND", jacksonville: "JAX", jacksonvillejaguars: "JAX",
    kansascity: "KC", kansascitychiefs: "KC", lasvegas: "LV", lasvegasraiders: "LV", losangeleschargers: "LAC", chargers: "LAC",
    losangelesrams: "LAR", rams: "LAR", miami: "MIA", miamidolphins: "MIA", minnesota: "MIN", minnesotavikings: "MIN",
    newengland: "NE", newenglandpatriots: "NE", neworleans: "NO", neworleanssaints: "NO", newyorkgiants: "NYG", giants: "NYG",
    newyorkjets: "NYJ", jets: "NYJ", philadelphia: "PHI", philadelphiaeagles: "PHI", pittsburgh: "PIT", pittsburghsteelers: "PIT",
    sanfrancisco: "SF", sanfrancisco49ers: "SF", seattle: "SEA", seattleseahawks: "SEA", tampa: "TB", tampabay: "TB",
    tampabaybuccaneers: "TB", tennessee: "TEN", tennesseetitans: "TEN", washington: "WSH", washingtoncommanders: "WSH",
  };
  if (aliases[text]) return aliases[text];
  const known = ["ARI", "ATL", "BAL", "BUF", "CAR", "CHI", "CIN", "CLE", "DAL", "DEN", "DET", "GB", "HOU", "IND", "JAX", "KC", "LV", "LAC", "LAR", "MIA", "MIN", "NE", "NO", "NYG", "NYJ", "PHI", "PIT", "SF", "SEA", "TB", "TEN", "WSH"];
  return known.find((code) => text === code.toLowerCase()) || String(value || "").trim().toUpperCase();
}

function normalizeText(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function createWeeklyMultiCurrentHandler(overrides = {}) {
  const createClient = overrides.createClient || createWeeklyMultiClient;
  const getNow = overrides.getNow || (() => new Date());
  const resolveDisplayContext = overrides.resolveDisplayContext || ((now) =>
    resolveDisplayWeekContext(now, { fetchGames: overrides.fetchGames }));
  const fetchGames = overrides.fetchGames || fetchScheduleGamesForWindow;
  const settle = overrides.settleLegs || ((record) =>
    settleLockedLegs(record, { fetchGames, fetchStats: overrides.fetchStats, normaliseCode: normalizeCode }));

  return async function handler(req, res) {
    setWeeklyMultiReadCache(res, 30);
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ error: "Method not allowed" });
    }

    try {
      const now = getNow();
      const cycle = getDisplayLockCycle(now);
      const savedBody = async (savedRecord, legResults, unresolved) => {
        setWeeklyMultiReadCache(res, unresolved ? 30 : 180);
        return res.status(200).json({
          status: savedRecord.generated_late ? "generated late" : savedRecord.partial ? "partial" : "locked",
          locked: true,
          season: savedRecord.season,
          week: savedRecord.week,
          record: savedRecord,
          ...(legResults ? { legResults } : {}),
        });
      };
      const readRecord = async (lockAtMs) => {
        const { data, error } = await createClient()
          .from("weekly_best_multis")
          .select("*")
          .eq("lock_at", new Date(lockAtMs).toISOString())
          .maybeSingle();
        if (error) throw error;
        return data;
      };
      // A specific week (Picks page week picker): that week's locked Multi, or none.
      const requestedWeek = Number(req.query?.week);
      if (req.query?.week !== undefined) {
        const requestedSeason = Number(req.query?.season);
        if (!Number.isInteger(requestedWeek) || requestedWeek < 1 || requestedWeek > 22 ||
            !Number.isInteger(requestedSeason) || requestedSeason < 2002) {
          return res.status(400).json({ error: "Invalid season or week" });
        }
        const { data: weekRecords, error: weekError } = await createClient()
          .from("weekly_best_multis").select("*")
          .eq("season", requestedSeason).eq("week", requestedWeek);
        if (weekError) throw weekError;
        const weekRecord = [...(weekRecords || [])].sort((x, y) => Date.parse(y.lock_at) - Date.parse(x.lock_at))
          .find((row) => row.legs?.length);
        if (!weekRecord) {
          setWeeklyMultiReadCache(res, 180);
          return res.status(200).json({ status: "none", locked: false, season: requestedSeason, week: requestedWeek });
        }
        const weekStarted = (weekRecord.legs || []).some((leg) => new Date(leg.kickoff || 0).getTime() <= now.getTime());
        const weekSettlement = (weekRecord.legs || []).some(isPlayerLeg) && weekStarted ? await settle(weekRecord) : null;
        return savedBody(weekRecord, weekSettlement?.legResults, weekSettlement?.unresolved);
      }
      const savedRecord = await readRecord(cycle.lockAt);
      if (savedRecord) {
        const hasPlayerLegs = (savedRecord.legs || []).some(isPlayerLeg);
        const started = (savedRecord.legs || []).some((leg) => new Date(leg.kickoff || 0).getTime() <= now.getTime());
        const settlement = hasPlayerLegs && started ? await settle(savedRecord) : null;
        return savedBody(savedRecord, settlement?.legResults, settlement?.unresolved);
      }
      if (cycle.lockAt > now.getTime()) {
        // An unresolved prior week remains visible only until a current lock exists.
        const previous = await readRecord(cycle.lockAt - 7 * 24 * 60 * 60 * 1000);
        if (previous?.legs?.length) {
          const settlement = await settle(previous);
          if (settlement.unresolved) return savedBody(previous, settlement.legResults, true);
        }
      }
      const context = await resolveDisplayContext(now);
      if (!context.available) {
        setWeeklyMultiReadCache(res, 30);
        return res.status(200).json({
          status: "not ready",
          locked: false,
          placeholder: false,
          season: context.season,
          week: context.week,
          lockAt: context.lockAt,
          reason: context.reason,
          message: "Weekly Best Multi is not ready yet. Please check back later.",
        });
      }
      const firstKickoff = new Date(context.firstKickoffAt || "").getTime();
      if (Number.isFinite(firstKickoff) && now.getTime() >= firstKickoff) {
        // Keep the existing saved-authority diagnostic without generating inputs.
        const rows = await readStoredRows(createClient(), (query) =>
          query.eq("season", context.season).eq("week", context.week), { columns: "data_quality" });
        const lockable = savedPredictionRows(rows).some((row) =>
          snapshotAuthority(row, { season: context.season, week: context.week, lockAt: context.lockAt }).authoritative);
        setWeeklyMultiReadCache(res, 30);
        return res.status(200).json(lockable ? {
          status: "not ready",
          locked: false,
          season: context.season,
          week: context.week,
          lockAt: context.lockAt,
          message: `No shared Weekly Best Multi has been locked for Week ${context.week}. Locking requires fresh, complete saved predictions and eligible Best Bets with current odds.`,
        } : {
          status: "missed",
          locked: false,
          season: context.season,
          week: context.week,
          firstKickoffAt: context.firstKickoffAt,
          message: "No Weekly Best Multi was locked for this week.",
        });
      }
      setWeeklyMultiReadCache(res, 30);
      return res.status(200).json({
        status: "not ready",
        locked: false,
        season: context.season,
        week: context.week,
        lockAt: context.lockAt,
        message: `No shared Weekly Best Multi has been locked for Week ${context.week}. Locking requires fresh, complete saved predictions and eligible Best Bets with current odds.`,
      });
    } catch (error) {
      console.error("Weekly Best Multi read failed", error);
      setWeeklyMultiReadCache(res, 30);
      return res.status(500).json({ error: "Weekly Best Multi read failed" });
    }

function setWeeklyMultiReadCache(res, seconds) {
  res.setHeader("Cache-Control", `public, s-maxage=${seconds}, stale-while-revalidate=${seconds}`);
  res.setHeader("CDN-Cache-Control", `public, s-maxage=${seconds}`);
  res.setHeader("Vercel-CDN-Cache-Control", `public, s-maxage=${seconds}, stale-while-revalidate=${seconds}`);
}
  };
}

export function createWeeklyMultiLockHandler(overrides = {}) {
  return createWeeklyMultiPreparationHandler(overrides);
}
