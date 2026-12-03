import { handler as standings } from "../api/nfl/standings.js";

export const STANDINGS_AVAILABLE = false;
import { handler as personnel } from "../api/nfl/qb-roster-health.js";
import { handler as kicker } from "../api/nfl/kicker-stats.js";
import { handler as teamForm, databaseToSnapshot, writePredictionVersion } from "../api/nfl/game-stats.js";
import { handler as opponentNetwork, createOpponentNetworkHandler, validateWeeklyOpponentNetwork } from "../api/nfl/opponent-network.js";
import { handler as playByPlay } from "../api/nfl/play-by-play.js";
import { handler as roster } from "../api/nfl/sleeper-players.js";
import { handleOddsRequest, getCurrentWeekWindow, readStoredOddsForWeek } from "../api/nfl/odds.js";
import { getFullGamePrediction } from "../src/services/gamePredictionService.js";
import { buildPredictionSnapshot } from "../src/services/predictionSnapshot.js";
import { findOddsForGame } from "../src/services/oddsApi.js";
import { completePrediction, predictionCompletenessStatus, retainPrediction } from "./predictionEligibility.js";
import { mergeStoredOdds, getLockCycle } from "./weeklyMulti.js";
import { randomUUID } from "node:crypto";
import { PRESERVED_LOCK_THROUGH, LOCK_PROVENANCE_VERSION, lockPredictionRejections, generationCutoffFor } from "./weeklyLockProvenance.js";
import dataset from "../api/nfl/nflverse-team-metrics.js";
import { buildBestBets, BEST_BETS_CANDIDATE_VERSION } from "../src/services/bestBetsService.js";
import { validateOddsEvents } from "../src/services/quoteValidation.js";
import { PLAYER_PROPS_HELD } from "../src/services/playerPropPolicy.js";
import playerGameLogs from "../data/player-game-logs-2026.js";
import { createPropUsageModel } from "./propUsageModel.js";

// One usage model per server instance, built from the weekly player game logs.
let propModelInstance = null;
export function serverPropModel(season = 2026) {
  if (Number(playerGameLogs?.season) !== Number(season)) return null;
  propModelInstance ||= createPropUsageModel(playerGameLogs);
  return propModelInstance;
}
import { savedGameIdentity } from "../src/services/savedGameIdentity.js";

export function refreshSavedBestBets(snapshot, odds, now, { displayOnly = false, holdPlayerProps = PLAYER_PROPS_HELD, propModel = serverPropModel(snapshot?.season) } = {}) {
  if (!displayOnly && snapshot.bestBets?.candidateVersion === BEST_BETS_CANDIDATE_VERSION &&
      Array.isArray(snapshot.bestBets.candidates)) return snapshot;
  if (!completePrediction(snapshot) || (!displayOnly && Date.parse(snapshot.kickoff) <= now.getTime())) {
    throw new Error("Candidate repair requires a complete pre-kickoff prediction");
  }
  const game = savedGameIdentity(snapshot);
  if (!game) throw new Error("Saved prediction canonical schedule identity unavailable or conflicting");
  const event = findOddsForGame(odds.events, game);
  if (!displayOnly && !event?.bookmakers?.length) throw new Error(`Stored odds missing for ${snapshot.awayCode} at ${snapshot.homeCode}`);
  const teamMetrics = Number(dataset.season) === snapshot.season ? {
    away: { team: snapshot.awayCode, ...dataset.metricsByWeek?.[snapshot.week]?.[snapshot.awayCode] },
    home: { team: snapshot.homeCode, ...dataset.metricsByWeek?.[snapshot.week]?.[snapshot.homeCode] },
  } : null;
  const bestBets = buildBestBets({
    holdPlayerProps: holdPlayerProps || !propModel, propModel,
    game, prediction: snapshot.predictionPayload, playerProjections: snapshot.playerProjections,
    personnelViews: snapshot.personnelViews,
    oddsEvent: event, dataQuality: snapshot.dataQuality, teamMetrics, asOf: snapshot.generatedAt, quoteAsOf: now,
  });
  return { ...snapshot, bestBets, ...(displayOnly ? { displayBestBetsAsOf: now.toISOString() } : {}),
    dataQuality: { ...snapshot.dataQuality, bestBets, bestBetsPayload: bestBets } };
}

export async function invoke(handler, query = {}, options = {}) {
  let status = 200, body;
  const response = {
    setHeader() {}, status(code) { status = code; return this; },
    json(value) { body = value; return this; },
  };
  await handler({ method: "GET", query, ...options }, response);
  if (status >= 400) throw new Error(`Prediction input request failed (${status}): ${body?.error || "unavailable"}`);
  return body;
}

export async function readPredictionOdds(client, now, context) {
  const currentWeek = getCurrentWeekWindow(now.getTime()).week;
  if (context && context.season === 2026 && context.week !== currentWeek) {
    // A post-lock catch-up re-reads the lock week's persisted snapshots directly.
    const { core, props } = await readStoredOddsForWeek(client, context.week, now.getTime());
    const merged = mergeStoredOdds(core, props);
    if (!merged.events.length) throw new Error("Stored odds snapshots are unavailable");
    return merged;
  }
  if (context && (context.season !== 2026 || currentWeek !== context.week)) {
    throw new Error("Stored odds season/week does not match the schedule lock week");
  }
  const payloads = [];
  for (const url of ["/api/nfl/odds", "/api/nfl/odds?props=1&source=snapshot"]) {
    payloads.push(await invoke((req, res) => handleOddsRequest(req, res, { client, now: now.getTime() }), {}, { url }));
  }
  const merged = mergeStoredOdds(...payloads);
  if (!merged.events.length) throw new Error("Stored odds snapshots are unavailable");
  return merged;
}

// personnelCutoffs: optional Map of `${away}:${home}` to that game's kickoff, used by the late injury
// refresh so each game reads injury news up to its own kickoff (still never after it).
export function createServerPredictionInputLoader({ weeklyNetwork, sourceGames, weeklyCutoff, personnelCutoffs = null } = {}) {
  if (weeklyNetwork) validateWeeklyOpponentNetwork(weeklyNetwork, weeklyNetwork.season, weeklyNetwork.week);
  const networkHandler = weeklyNetwork ? createOpponentNetworkHandler({
    loadNetwork: async (season, week) => {
      validateWeeklyOpponentNetwork(weeklyNetwork, season, week);
      return weeklyNetwork;
    },
  }) : opponentNetwork;
  const shared = new Map();
  const once = (key, load) => {
    if (!shared.has(key)) shared.set(key, load());
    return shared.get(key);
  };
  return ({ away, home, season, week }) => {
    const query = { away, home, season, week };
    return {
      // Standings (home/road records) do not feed predictions: home field uses its prior and the
      // 2026 external venue factors. Turning them on changes predictions and needs testing first.
      standings: STANDINGS_AVAILABLE ? once(`standings:${season}`, () => invoke(standings, { season }).then((body) => body.data)) : Promise.resolve(null),
      personnel: invoke(personnel, query, (personnelCutoffs?.get(`${away}:${home}`) || weeklyCutoff)
        ? { predictionCutoff: personnelCutoffs?.get(`${away}:${home}`) || weeklyCutoff } : {}),
      kicker: invoke(kicker, { ...query, season: season - 1 }),
      teamForm: invoke(teamForm, query, sourceGames ? { predictionSeasonGames: sourceGames } : {}),
      opponentNetwork: invoke(networkHandler, query),
      playByPlay: invoke(playByPlay, query),
      playerMetrics: invoke(teamForm, { ...query, action: "player-metrics" }),
      awayRoster: once(`roster:${away}`, () => invoke(roster, { team: away })),
      homeRoster: once(`roster:${home}`, () => invoke(roster, { team: home })),
    };
  };
}

export function createServerPredictionGenerator(options = {}) {
  const loadInputs = options.loadInputs || createServerPredictionInputLoader(options);
  return async (game, odds, now) => {
    const validated = validateOddsEvents(odds.events, { now });
    const cleanEvents = validated.events.map((event) => ({ ...event,
      bookmakers: (event.bookmakers || []).map((book) => ({ ...book,
        markets: (book.markets || []).map((market) => ({ ...market,
          outcomes: (market.outcomes || []).filter((outcome) => outcome.quoteValidation?.status === "validated" &&
            outcome.quoteSource?.rolloverFallback !== true),
        })).filter((market) => market.outcomes.length),
      })),
    }));
    const oddsEvent = findOddsForGame(cleanEvents, game);
    if (!oddsEvent?.bookmakers?.length) throw new Error(`Stored odds missing for ${game.away} at ${game.home}`);
    const result = await getFullGamePrediction(game, oddsEvent, {
      season: game.season, forceRefresh: true,
      loadInputs, propModel: options.propModel ?? serverPropModel(game.season),
    });
    const snapshot = buildPredictionSnapshot(game, result, oddsEvent, now);
    const completeness = predictionCompletenessStatus(snapshot);
    if (!completeness.complete || !result.dataQuality.playByPlay) {
      const failed = Object.entries(completeness).filter(([name, passed]) => name !== "complete" && !passed)
        .map(([name]) => name);
      if (!result.dataQuality.playByPlay) failed.push("playByPlay");
      throw new Error(`Incomplete current-model prediction: ${failed.join(", ")}`);
    }
    const dependencies = result.prediction.market?.active ? (oddsEvent.bookmakers || []).flatMap((book) =>
      (book.markets || []).filter((market) => ["spreads", "totals"].includes(market.key))
        .flatMap((market) => market.outcomes.map((outcome) => ({
          market: market.key, quoteId: outcome.quoteSource?.id || null,
          timestamp: outcome.quoteSource?.timestamp || outcome.updatedAt || market.last_update || book.last_update,
        })))) : [];
    return { ...snapshot, generationMarketDependencies: dependencies };
  };
}

export async function saveAuthoritativePrediction(client, snapshot, now, { requireLockProvenance = false, repriceGeneratedAt } = {}) {
  const cutoff = new Date(getLockCycle(new Date(snapshot.kickoff)).lockAt).toISOString();
  if (snapshot.season === 2026 && snapshot.week === 7) throw new Error("Historical Week 7 prediction writes prohibited");
  const generationCutoff = Date.parse(generationCutoffFor(cutoff));
  const lockEligible = cutoff > PRESERVED_LOCK_THROUGH && now.getTime() < generationCutoff &&
    Date.parse(snapshot.generatedAt) < generationCutoff;
  if (!completePrediction(snapshot) || new Date(snapshot.kickoff).getTime() <= now.getTime()) {
    throw new Error("Only complete pre-kickoff predictions may be saved by the refresh");
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: existing, error } = await client.from("prediction_snapshots").select("*")
      .eq("season", snapshot.season).eq("week", snapshot.week)
      .eq("away_code", snapshot.awayCode).eq("home_code", snapshot.homeCode).maybeSingle();
    if (error) throw new Error("Reading shared prediction failed");
    const saved = existing ? databaseToSnapshot(existing) : null;
    // Replace only the exact prediction found outdated; a newer concurrent save wins.
    const reprice = Boolean(repriceGeneratedAt) && saved?.authoritative === true &&
      saved.generatedAt === repriceGeneratedAt && !saved.frozenAt && !saved.actualWinner && !saved.gradedAt &&
      Date.parse(snapshot.generatedAt) > Date.parse(repriceGeneratedAt);
    if (!reprice && retainPrediction(saved, snapshot, now, true) &&
        (!requireLockProvenance || !lockEligible || saved.frozenAt || saved.actualWinner ||
          !lockPredictionRejections(saved, { season: snapshot.season, week: snapshot.week, lockAt: cutoff }, now).length)) return existing;
    const predictionId = existing?.data_quality?.snapshot?.id || snapshot.id || randomUUID();
    const authoritative = {
      ...snapshot, id: predictionId, authoritative: true,
      lockProvenance: lockEligible ? {
        version: LOCK_PROVENANCE_VERSION, source: "server-prepared", predictionId,
        generationCutoff: cutoff,
        inputs: Object.entries(snapshot.dataQuality?.sources || {})
          .filter(([source]) => ["playByPlay", "teamForm", "personnel", "playerMetrics", "odds", "weather", "kicker", "opponentNetwork"].includes(source))
          .map(([source, value]) => ({ source, observedAt: value.updatedAt || null, available: value.available === true })),
        marketDependencies: snapshot.generationMarketDependencies ||
          (snapshot.predictionPayload?.market?.active ? null : []),
      } : null,
    };
    if (requireLockProvenance && (!lockEligible ||
        lockPredictionRejections(authoritative, { season: snapshot.season, week: snapshot.week, lockAt: cutoff }, now).length)) {
      throw new Error("AUTHORITATIVE_LOCK_PROVENANCE_REQUIRED");
    }
    const written = await writePredictionVersion(client, authoritative, existing);
    if (!written.error) return written.data;
    if (!["23505", "CONCURRENT_WRITE"].includes(written.error.code)) throw new Error("Saving shared prediction failed");
  }
  throw new Error("Concurrent prediction persistence did not settle; lock aborted");
}
