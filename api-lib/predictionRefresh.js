import { readStoredRows } from "./weekPredictionRows.js";
import process from "node:process";
import { fetchSchedule } from "../scripts/balldontlie-schedule.mjs";
import { createSnapshotClient } from "./oddsSnapshots.js";
import { secureBearerMatches, getLockCycle } from "./weeklyMulti.js";
import { buildWeeklyLockPlan, saveWeeklyLockPlan } from "./weeklyLockAudit.js";
import { lockPredictionRejections, generationCutoffFor } from "./weeklyLockProvenance.js";
import { createServerPredictionGenerator, readPredictionOdds, saveAuthoritativePrediction } from "./serverPredictions.js";
import { databaseToSnapshot } from "../api/nfl/game-stats.js";
import { getCurrentWeekWindow } from "../api/nfl/odds.js";
import { loadWeeklyOpponentNetwork, validateWeeklyOpponentNetwork, NFL_TEAMS } from "../api/nfl/opponent-network.js";
import { completePrediction, predictionCompletenessStatus, predictionMissingOdds, predictionMissingExternalFactors, predictionOddsOutdated, predictionAvailabilityOutdated } from "./predictionEligibility.js";
import { predictionFeatureStatus, PREDICTION_FEATURE_VERSION } from "../src/services/predictionFeatures.js";
import { playerTeam } from "./playerMetrics.js";
import { findOddsForGame } from "../src/services/oddsApi.js";
import { pickIsFinal } from "../src/services/pickStatus.js";
import { thinSampleFlags } from "./thinSampleFlags.js";
import { providerCache, HOUR, DAY } from "./serverCache.js";
import dataset from "../api/nfl/nflverse-team-metrics.js";
import externalFactors from "../src/services/externalFactors2026Data.js";
import { appWeekOf } from "../src/services/seasonWeeks.js";

const finiteTree = (value) => typeof value === "number" ? Number.isFinite(value)
  : !value || typeof value !== "object" || Object.values(value).every(finiteTree);
const identity = (game) => `${game.away}:${game.home}`;
export const INJURY_REFRESH_MIN_LEAD_MS = 60 * 60 * 1000;
export const INJURY_REFRESH_MIN_AGE_MS = 2 * 60 * 60 * 1000;
// The late team-news refresh re-runs every due game in one call (owner, 2026-12-09: "It should be
// running everything at once"), three at a time and sharing one load of the week's data. A new game
// only starts this long into the call, so the call finishes inside Vercel's 60 seconds; anything
// left is picked up by the next call.
export const INJURY_REFRESH_START_BUDGET_MS = 25000;

// afterFirstKickoff: the late injury refresh may run after the week's first game has started;
// started games are then skipped, never refreshed.
export function predictionRefreshContext(sourceGames, now, external = externalFactors, { afterFirstKickoff = false } = {}) {
  const season = dataset.season;
  const { week } = getCurrentWeekWindow(now.getTime());
  const selected = new Map(), teams = new Set(), scheduleIds = new Map();
  for (const game of sourceGames) {
    if (Number(game.season) !== season || appWeekOf(game) !== week) continue;
    const away = playerTeam(game.visitor_team?.abbreviation), home = playerTeam(game.home_team?.abbreviation);
    if (!NFL_TEAMS.includes(away) || !NFL_TEAMS.includes(home) || away === home || !Number.isFinite(Date.parse(game.date))) {
      throw new Error("Invalid prediction refresh schedule game");
    }
    const id = String(game.id ?? "");
    if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))) {
      throw new Error("Missing or malformed canonical schedule ID");
    }
    const entry = { id, season, week, away, home, sourceDate: game.date,
      venue: game.venue, scheduleContext: game.scheduleContext };
    const sameId = sourceGames.filter((source) => String(source.id) === id);
    if (sameId.some((source) => Number(source.season) !== season || appWeekOf(source) !== week ||
        playerTeam(source.visitor_team?.abbreviation) !== away ||
        playerTeam(source.home_team?.abbreviation) !== home ||
        Date.parse(source.date) !== Date.parse(entry.sourceDate))) {
      throw new Error("Conflicting canonical schedule ID provenance");
    }
    if (scheduleIds.has(id) && scheduleIds.get(id) !== identity(entry)) {
      throw new Error("Canonical schedule ID assigned to multiple matchups");
    }
    scheduleIds.set(id, identity(entry));
    const key = identity(entry), existing = selected.get(key);
    if (existing) {
      if (existing.id !== id || Date.parse(existing.sourceDate) !== Date.parse(entry.sourceDate)) throw new Error("Conflicting prediction schedule duplicate");
      continue;
    }
    if (teams.has(away) || teams.has(home)) throw new Error("Team scheduled more than once in prediction week");
    teams.add(away); teams.add(home); selected.set(key, entry);
  }
  const games = [...selected.values()].sort((a, b) => Date.parse(a.sourceDate) - Date.parse(b.sourceDate) || identity(a).localeCompare(identity(b)));
  if (!games.length) throw new Error("Current-week prediction schedule unavailable");
  const cutoff = games[0].sourceDate;
  if (!afterFirstKickoff && Date.parse(cutoff) <= now.getTime()) throw new Error("Prediction refresh prohibited after the weekly first kickoff");
  const metrics = dataset.metricsByWeek?.[week];
  if (!metrics || games.some((g) => [g.away, g.home].some((code) =>
    Date.parse(metrics[code]?.situational?.cutoff) !== Date.parse(cutoff)))) {
    throw new Error("Schedule first kickoff differs from current situational artifact cutoff");
  }
  // External factors must include the week just finished; older data would pass as current.
  if (external?.season !== season || Number(external.maxCompletedWeek) !== week - 1) {
    throw new Error(`External factors cover Week ${external?.maxCompletedWeek}, expected Week ${week - 1}`);
  }
  return { season, week, cutoff, games };
}

export function validatePredictionRefreshBatch(snapshots, context, now) {
  if (snapshots.length !== context.games.length) throw new Error("Incomplete prediction refresh batch");
  for (let index = 0; index < snapshots.length; index++) {
    const s = snapshots[index], g = context.games[index];
    const p = s?.predictionPayload;
    if (!completePrediction(s) || !predictionFeatureStatus(s).complete || !finiteTree(s) ||
        ![s.fourthDownAwayScore, s.fourthDownHomeScore, p?.continuousMargin,
          s.fourthDownAwayWinProbability, s.fourthDownHomeWinProbability].every(Number.isFinite) ||
        s.fourthDownAwayScore < 0 || s.fourthDownHomeScore < 0 ||
        s.fourthDownAwayWinProbability < 0 || s.fourthDownAwayWinProbability > 1 ||
        s.fourthDownHomeWinProbability < 0 || s.fourthDownHomeWinProbability > 1 ||
        s.season !== context.season || s.week !== context.week || s.awayCode !== g.away || s.homeCode !== g.home ||
        Date.parse(s.kickoff) !== Date.parse(g.sourceDate) || Date.parse(s.kickoff) <= now.getTime() ||
        !Number.isFinite(Date.parse(s.generatedAt)) || Date.parse(s.generatedAt) > now.getTime() + 60000 ||
        p.away?.score !== s.fourthDownAwayScore || p.home?.score !== s.fourthDownHomeScore ||
        p.total !== p.away.score + p.home.score ||
        p.awayWinProbability !== s.fourthDownAwayWinProbability ||
        p.homeWinProbability !== s.fourthDownHomeWinProbability ||
        Math.abs(p.awayWinProbability + p.homeWinProbability - 1) > .0011 ||
        !Array.isArray(s.playerProjections?.away?.players) || !s.playerProjections.away.players.length ||
        !Array.isArray(s.playerProjections?.home?.players) || !s.playerProjections.home.players.length) {
      throw new Error(`Incomplete or inconsistent current-feature prediction: ${g.away} at ${g.home}`);
    }
  }
}

// The provider allows one page every 12.5 seconds, which took about half of each refresh
// call. A refresh is many calls in a row, so they share one recent complete schedule.
export const SCHEDULE_CACHE_MS = 10 * 60 * 1000;
export function createCachedSchedule({ load = fetchSchedule, now = Date.now, maxAgeMs = SCHEDULE_CACHE_MS } = {}) {
  let cached = null;
  return async (season, options) => {
    if (!cached || cached.season !== season || now() - cached.at > maxAgeMs) {
      const games = await load(season, options);
      cached = { season, games, at: now() };
    }
    return structuredClone(cached.games);
  };
}

// Every scheduled run used to download the season schedule itself (3+ pages, 12.5 seconds apart),
// and BALLDONTLIE answered "too many requests" with 30-48 second waits, so on 9 Dec 2026 every
// late team-news run ran out of time before re-running a single game. The schedule is now kept in
// the shared server cache: a run uses the kept copy at once (up to three days old) and a fresh one
// is fetched in the background once the copy is an hour old. Only the first run with no copy at
// all waits for BALLDONTLIE.
export const SCHEDULE_SHARED_TTL_MS = HOUR;
export const SCHEDULE_SHARED_STALE_MS = 3 * DAY;
export function sharedScheduleLoader({ cache = providerCache, load = fetchSchedule } = {}) {
  return (season, options) => cache(`balldontlie-schedule:${season}`, SCHEDULE_SHARED_TTL_MS,
    () => load(season, options), { staleMs: SCHEDULE_SHARED_STALE_MS });
}

// One per server instance: a new handler is built for every request.
const sharedSchedule = createCachedSchedule({ load: sharedScheduleLoader() });

export function createPredictionRefreshHandler(overrides = {}) {
  const getNow = overrides.getNow || (() => new Date());
  const createClient = overrides.createClient || createSnapshotClient;
  const readSchedule = overrides.readSchedule || sharedSchedule;
  const resolveContext = overrides.resolveContext || predictionRefreshContext;
  const readOdds = overrides.readOdds || readPredictionOdds;
  const loadNetwork = overrides.loadNetwork || loadWeeklyOpponentNetwork;
  const createGenerator = overrides.createGenerator || createServerPredictionGenerator;
  const save = overrides.savePrediction || saveAuthoritativePrediction;
  const savePlan = overrides.saveLockPlan || saveWeeklyLockPlan;
  const batchLimit = overrides.batchLimit || 2;
  const injuryBatchLimit = overrides.injuryBatchLimit || Infinity;
  // Lock morning works the same way: the Multi only locks once every game is current, so each call
  // runs every game that needs it within the time budget (owner, 2026-12-09: the Multi has to lock).
  const lockBatchLimit = overrides.lockBatchLimit || overrides.batchLimit || Infinity;
  const clock = overrides.clock || Date.now;
  return async (req, res) => {
    const startedAt = clock();
    res.setHeader("Cache-Control", "no-store");
    if (!["GET", "POST"].includes(req.method)) return res.status(405).json({ error: "Method not allowed" });
    if (!secureBearerMatches(req.headers?.authorization, process.env.CRON_SECRET)) return res.status(401).json({ error: "Unauthorized" });
    try {
      const now = getNow();
      const dryRun = req.method !== "POST" || req.body?.dryRun !== false;
      const sourceGames = await readSchedule(dataset.season, { deadline: Date.now() + 55000 });
      // Injury refresh: each pick is tentative until it locks, 10 am Brisbane the day before its game
      // (pickStatus.js). Until then it is re-run with current team news, at most every two
      // hours, and the new prediction replaces it. A locked pick is never re-run. Started, graded and frozen games are never touched.
      const injuryRefresh = req.body?.injuryRefresh === true;
      if (injuryRefresh && req.body?.prepareWeeklyLock === true) return res.status(400).json({ error: "Injury refresh can't prepare the Multi" });
      const context = await resolveContext(sourceGames, now, undefined, { afterFirstKickoff: injuryRefresh });
      context.games = [...context.games].sort((a, b) =>
        Date.parse(a.sourceDate) - Date.parse(b.sourceDate) || identity(a).localeCompare(identity(b)));
      if (context.season === 2026 && context.week === 7) throw new Error("HISTORICAL_WEEK_7_PRESERVED");
      const prepareWeeklyLock = req.body?.prepareWeeklyLock === true;
      const lockContext = { ...context, lockAt: new Date(getLockCycle(new Date(context.cutoff)).lockAt).toISOString() };
      if (prepareWeeklyLock) buildWeeklyLockPlan(lockContext, now);
      const client = createClient();
      const weekRows = (query) => query.eq("season", context.season).eq("week", context.week);
      const rows = await readStoredRows(client, weekRows)
        .catch(() => { throw new Error("Reading prediction refresh inputs failed"); });
      const prior = new Map();
      for (const row of rows || []) {
        const s = databaseToSnapshot(row), key = `${s.awayCode}:${s.homeCode}`;
        if (prior.has(key)) throw new Error("Duplicate saved prediction identity");
        prior.set(key, s);
      }
      const odds = await readOdds(client, now, context);
      // Reprice only while this week's immutable Multi can still be locked.
      let canReprice = false;
      if (prepareWeeklyLock && now.getTime() < Date.parse(generationCutoffFor(lockContext.lockAt))) {
        const { data: lockedMulti, error: lockedError } = await client.from("weekly_best_multis").select("*")
          .eq("lock_at", lockContext.lockAt).maybeSingle();
        if (lockedError) throw new Error("Reading locked Multi state failed");
        canReprice = !lockedMulti;
      }
      const repriced = new Map();
      let generator;
      const generate = async (game) => {
        generator ||= loadNetwork(context.season, context.week, { sourceGames, cutoff: context.cutoff, now })
          .then((network) => createGenerator({
            weeklyNetwork: validateWeeklyOpponentNetwork(network, context.season, context.week),
            sourceGames, weeklyCutoff: context.cutoff,
            personnelCutoffs: injuryRefresh ? new Map(context.games.map((entry) => [identity(entry), entry.sourceDate])) : null,
          }));
        return (await generator)(game, odds, now);
      };
      const generated = [];
      let reused = 0;
      let selected = 0, remaining = 0;
      const processedGames = [];
      const failures = [], saved = [];
      for (let index = 0; index < context.games.length; index += 3) {
        const slice = await Promise.all(context.games.slice(index, index + 3).map(async (game) => {
          const existing = prior.get(identity(game));
          if (injuryRefresh) {
            const due = existing?.authoritative && !existing.frozenAt && !existing.actualWinner && !existing.gradedAt &&
              !pickIsFinal(existing, now.getTime()) &&
              Date.parse(existing.kickoff) === Date.parse(game.sourceDate) &&
              Date.parse(game.sourceDate) > now.getTime() + INJURY_REFRESH_MIN_LEAD_MS &&
              !(Date.parse(existing.generatedAt) >= now.getTime() - INJURY_REFRESH_MIN_AGE_MS);
            if (!due) { reused++; return null; }
            if (selected >= injuryBatchLimit || (selected > 0 && clock() - startedAt >= INJURY_REFRESH_START_BUDGET_MS)) { remaining++; return null; }
            selected++;
            try {
              const snapshot = await generate(game);
              if (predictionMissingExternalFactors(snapshot)) throw new Error("Missing current active external-factor evidence");
              validatePredictionRefreshBatch([snapshot], { ...context, games: [game] }, getNow());
              return { game, snapshot, repriceGeneratedAt: existing.generatedAt };
            } catch (error) {
              return { game, error };
            }
          }
          const currentEvent = findOddsForGame(odds?.events, game);
          const currentOddsAvailable = currentEvent?.bookmakers?.some((book) => book.markets?.some((market) =>
            market.key && market.outcomes?.some((outcome) => Number(outcome.price) > 1)));
          const missingOddsNowAvailable = !existing?.frozenAt && !existing?.actualWinner &&
            Date.parse(existing?.kickoff) > now.getTime() &&
            predictionMissingOdds(existing) && currentOddsAvailable;
          const missingExternalFactors = existing?.authoritative && !existing.frozenAt && !existing.actualWinner && !existing.gradedAt &&
            Date.parse(existing.kickoff) > now.getTime() && predictionMissingExternalFactors(existing);
          // A pick that has locked (10 am the day before its game) is never replaced, even for a late Multi.
          const locked = Boolean(existing?.authoritative) && pickIsFinal(existing, now.getTime()) &&
            Date.parse(existing.kickoff) === Date.parse(game.sourceDate);
          if (prepareWeeklyLock && locked) { reused++; return null; }
          const outdated = canReprice && (predictionOddsOutdated(existing, currentEvent, now) ||
            predictionAvailabilityOutdated(existing, now));
          // Keep the original evidence untouched while there are still no odds to recover.
          const waitingForOdds = !prepareWeeklyLock && predictionMissingOdds(existing) && !currentOddsAvailable &&
            !existing?.frozenAt && !existing?.actualWinner && Date.parse(existing?.kickoff) > now.getTime() &&
            Object.entries(predictionCompletenessStatus(existing)).every(([name, passed]) =>
              ["complete", "odds", "assessed"].includes(name) || passed);
          if (existing?.authoritative && !outdated && waitingForOdds && predictionFeatureStatus(existing).complete &&
              existing.season === context.season && existing.week === context.week &&
              Date.parse(existing.kickoff) === Date.parse(game.sourceDate)) {
            reused++;
            return null;
          }
          if (existing?.authoritative && completePrediction(existing) && predictionFeatureStatus(existing).complete &&
              Date.parse(existing.kickoff) === Date.parse(game.sourceDate) &&
              !missingOddsNowAvailable && !missingExternalFactors && !outdated &&
              (!prepareWeeklyLock || !lockPredictionRejections(existing, lockContext, now).length)) {
            validatePredictionRefreshBatch([existing], { ...context, games: [game] }, getNow());
            reused++;
            return null;
          }
          const overBudget = prepareWeeklyLock && selected > 0 && clock() - startedAt >= INJURY_REFRESH_START_BUDGET_MS;
          if (selected >= (prepareWeeklyLock ? lockBatchLimit : batchLimit) || overBudget) { remaining++; return null; }
          selected++;
          processedGames.push(game);
          if (outdated) repriced.set(identity(game), existing.generatedAt);
          try {
            if (existing?.frozenAt || existing?.actualWinner || Date.parse(existing?.kickoff) <= now.getTime()) {
              throw new Error("Frozen, graded or started prediction cannot be refreshed");
            }
            const snapshot = await generate(game);
            if (predictionMissingExternalFactors(snapshot)) throw new Error("Missing current active external-factor evidence");
            return snapshot;
          } catch (error) {
            throw new Error(`${game.away} at ${game.home}: ${error instanceof Error ? error.message : "Prediction generation failed"}`, { cause: error });
          }
        }));
        if (!injuryRefresh) { generated.push(...slice); continue; }
        // Each game is saved as soon as its group is ready, and a game that fails is left for the next
        // run. Nothing used to be saved until every game had finished, so one refused provider call or a
        // slow finish threw away every game; on 10 Dec 2026 the Thursday pick never locked.
        for (const entry of slice.filter(Boolean)) {
          try {
            if (entry.error) throw entry.error;
            // The lock can pass while a run is going; a locked pick is never replaced.
            if (pickIsFinal(entry.snapshot, getNow().getTime())) { reused++; continue; }
            if (!dryRun) await save(client, entry.snapshot, getNow(), { repriceGeneratedAt: entry.repriceGeneratedAt });
            saved.push(entry.snapshot);
          } catch (error) {
            const reason = `${entry.game.away} at ${entry.game.home}: ${error instanceof Error ? error.message : "Prediction generation failed"}`;
            console.error("Team-news refresh skipped a game:", reason);
            failures.push(reason);
          }
        }
      }
      if (failures.length && !saved.length) throw new Error(failures.join("; "));
      const snapshots = injuryRefresh ? saved : generated.filter(Boolean);
      if (injuryRefresh) {
        remaining += failures.length;
        const pickOf = (p) => p.fourthDownAwayWinProbability >= p.fourthDownHomeWinProbability ? p.awayCode : p.homeCode;
        return res.status(200).json({
          status: dryRun ? "dry run" : "tentative picks updated", dryRun, injuryRefresh, season: context.season, week: context.week,
          processed: snapshots.length, remaining, complete: remaining === 0, reused, writes: dryRun ? 0 : snapshots.length, failures,
          thinSampleFlags: snapshots.flatMap((snapshot) => thinSampleFlags(snapshot)),
          updates: snapshots.map((snapshot) => {
            const before = prior.get(`${snapshot.awayCode}:${snapshot.homeCode}`);
            return { game: `${snapshot.awayCode} at ${snapshot.homeCode}`, pick: pickOf(snapshot), previousPick: pickOf(before),
              final: pickIsFinal(snapshot, now.getTime()), probabilities: [snapshot.fourthDownAwayWinProbability, snapshot.fourthDownHomeWinProbability] };
          }),
        });
      }
      const batchContext = { ...context, games: processedGames };
      validatePredictionRefreshBatch(snapshots, batchContext, getNow());
      if (!dryRun) {
        for (const snapshot of snapshots) {
          if (prior.get(`${snapshot.awayCode}:${snapshot.homeCode}`) !== snapshot) {
            await save(client, snapshot, getNow(), {
              requireLockProvenance: prepareWeeklyLock,
              repriceGeneratedAt: repriced.get(`${snapshot.awayCode}:${snapshot.homeCode}`),
            });
          }
        }
        const stored = await readStoredRows(client, weekRows)
          .catch(() => { throw new Error("Verifying refreshed predictions failed"); });
        const byGame = new Map((stored || []).map((row) => {
          const s = databaseToSnapshot(row);
          return [`${s.awayCode}:${s.homeCode}`, s];
        }));
        const saved = processedGames.map((game) => byGame.get(identity(game)));
        validatePredictionRefreshBatch(saved, batchContext, getNow());
        if (saved.some(predictionMissingExternalFactors)) throw new Error("Saved prediction missing current active external-factor evidence");
        if (prepareWeeklyLock && remaining === 0) {
          const saved = context.games.map((game) => byGame.get(identity(game)));
          validatePredictionRefreshBatch(saved, context, getNow());
          if (saved.some((snapshot) => lockPredictionRejections(snapshot, lockContext, getNow()).length)) {
            throw new Error("AUTHORITATIVE_LOCK_PROVENANCE_REQUIRED");
          }
          await savePlan(client, lockContext, getNow());
        }
      }
      return res.status(200).json({
        status: dryRun ? "dry run" : "refreshed", dryRun, prepareWeeklyLock, injuryRefresh, season: context.season, week: context.week,
        predictionFeatureVersion: PREDICTION_FEATURE_VERSION, networkComputations: generator ? 1 : 0,
        processed: snapshots.length, regenerated: snapshots.length, remaining, complete: remaining === 0,
        generated: snapshots.length, reused, writes: dryRun ? 0 : snapshots.length,
        thinSampleFlags: snapshots.flatMap((snapshot) => thinSampleFlags(snapshot)),
        predictions: snapshots.map((s) => ({
          game: `${s.awayCode} at ${s.homeCode}`, ...predictionFeatureStatus(s),
          playerProjections: s.playerProjections.available,
          score: [s.fourthDownAwayScore, s.fourthDownHomeScore],
          margin: s.predictionPayload.continuousMargin,
          probabilities: [s.fourthDownAwayWinProbability, s.fourthDownHomeWinProbability],
          predictionFeatureVersion: s.predictionFeatureVersion,
          thirdDown: s.predictionPayload.matchupIntelligence.situational.signals.find((v) => v.key === "thirdDown")?.available,
          redZone: s.predictionPayload.matchupIntelligence.situational.signals.find((v) => v.key === "redZone")?.available,
        })),
      });
    } catch (error) {
      console.error("Prediction-only refresh failed:", error instanceof Error ? error.message : "Unknown failure");
      return res.status(502).json({ error: "Prediction-only refresh failed", code: "PREDICTION_REFRESH_FAILED",
        reason: error instanceof Error ? error.message : "Unknown failure" });
    }
  };
}
