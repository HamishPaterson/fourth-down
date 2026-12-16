// services/predictionEngine.js
// Deterministic matchup projection with component-level weather effects.
import { getTeamRatings, getTeamRatingsHealth } from "./teamRatings.js";
import { getHomeFieldAdvantage } from "./homeFieldAdvantage.js";
import {
  computeExternalAdjustments2026,
  computeVariance2026,
  weatherPointsSplit,
  capExternalMarginAdjustment,
} from "./externalFactors2026.js";
import EXTERNAL_FACTORS_2026 from "./externalFactors2026Data.js";
import { buildExpectedPlayMix, buildMatchupIntelligence, pressureSignal, explainMatchupSignal } from "./matchupIntelligence.js";
import { buildSituationalMatchups, explainSituationalSignal } from "./situationalMatchups.js";
import { TEAM_NAMES } from "../data.js";
import {
  createDefaultSpecialTeamsModel,
  leagueOnlySpecialTeams,
  KICKER_EXPLANATION_CONFIDENCE,
} from "./specialTeams.js";

import { pickConfidence } from "./pickStrength.js";

const RATING_BASELINE = 75;
// Existing ingestion scale, now applied only inside the model, never stored as ESPN data.
const FPI_MODEL_SCALE = 3;
const BASE_PASS_RATIO = 0.6;
// Possessions are clamped to 12.8 and rounded up at most once, so 13 drive slots always suffice.
const MAX_SIMULATED_DRIVES = 13;
const CORRELATED_MATCHUP_LAYERS = ["rushMatchup", "passMatchup", "successMatchup", "explosiveMatchup"];
const SITUATIONAL_MATCHUP_LAYERS = ["thirdDownMatchup", "redZoneMatchup"];

const NFL_DIVISIONS = {
  "AFC East": ["BUF", "MIA", "NE", "NYJ"],
  "AFC North": ["BAL", "CIN", "CLE", "PIT"],
  "AFC South": ["HOU", "IND", "JAX", "TEN"],
  "AFC West": ["DEN", "KC", "LV", "LAC"],
  "NFC East": ["DAL", "NYG", "PHI", "WSH"],
  "NFC North": ["CHI", "DET", "GB", "MIN"],
  "NFC South": ["ATL", "CAR", "NO", "TB"],
  "NFC West": ["ARI", "LAR", "SF", "SEA"],
};

const TEAM_DIVISION = Object.fromEntries(
  Object.entries(NFL_DIVISIONS).flatMap(([division, teams]) =>
    teams.map((team) => [team, division])
  )
);

// Public aggregate evidence suggests comparable divisional matchups finish with
// margins roughly 1.2 points tighter. This is applied to the projected margin,
// not the total, and can later be replaced by a fitted historical coefficient.
const DIVISIONAL_MARGIN_COMPRESSION_POINTS = 1.2;

// Season scoring and team ratings alone give a margin of about the right size (each predicted
// point worth 1.10 over 1,714 games, 2016-2025). The opponent and matchup layers repeat much of
// the same information, so with everything added each predicted point was worth 0.78, and 0.60 to
// 0.72 on the picks saved in 2026. The whole margin is scaled, never one part of it, so the pick
// stays with the same team and the projected total does not move.
export const MARGIN_SCALE = 0.7;

export function predictMatchup(awayCode, homeCode, options = {}) {
  const away = normalizeTeamCode(awayCode), home = normalizeTeamCode(homeCode);
  const specialTeams = options.specialTeams || createDefaultSpecialTeamsModel(away, home);
  const predictionOptions = { ...options, specialTeams,
    inputEvidence: buildModelInputEvidence(away, home, options) };
  const baseline = predictCore(awayCode, homeCode, predictionOptions);
  const data = options.teamMetrics;
  if (!data || data.season !== options.season || data.week !== Number(options.week) ||
      data.away?.team !== away || data.home?.team !== home) {
    const leagueOnly = predictCore(away, home, {
      ...predictionOptions,
      specialTeams: leagueOnlySpecialTeams(specialTeams),
    });
    return { ...baseline,
      specialTeams: buildSpecialTeamsDiagnostics(baseline, leagueOnly, specialTeams),
      matchupIntelligence: { available: false, signals: [],
      reason: "Exact-season/week team matchup data unavailable" } };
  }
  // Personnel score effects must not alter the underlying matchup evidence.
  const evidenceLayers = { ...options.modelLayers };
  for (const layer of ["quarterback", "rosterHealth"]) {
    if (evidenceLayers[layer]) {
      evidenceLayers[layer] = { ...evidenceLayers[layer], active: false, awayPoints: 0, homePoints: 0 };
    }
  }
  const evidenceBaseline = predictCore(away, home, {
    ...predictionOptions, modelLayers: evidenceLayers,
    specialTeams: leagueOnlySpecialTeams(specialTeams),
  });
  const evidencePlayMix = buildExpectedPlayMix({ away, home, teamMetrics: data,
    playerMetrics: options.playerMetrics, prediction: evidenceBaseline, season: options.season, week: Number(options.week) });
  const playMix = buildExpectedPlayMix({ away, home, teamMetrics: data,
    playerMetrics: options.playerMetrics, prediction: baseline, season: options.season, week: Number(options.week) });
  const intelligence = buildMatchupIntelligence({ away, home, teamMetrics: data, playMix: evidencePlayMix });
  const phase1Layers = { ...options.modelLayers, ...intelligence.layers };
  const leagueOnlyModel = leagueOnlySpecialTeams(specialTeams);
  const phase1 = predictCore(away, home, {
    ...predictionOptions, modelLayers: phase1Layers, specialTeams: leagueOnlyModel,
  });
  const situational = buildSituationalMatchups({ away, home, teamMetrics: data,
    season: options.season, week: Number(options.week), kickoff: options.kickoff });
  const modelLayers = { ...phase1Layers, ...situational.layers };
  const evidenceResult = predictCore(away, home, {
    ...predictionOptions,
    modelLayers: situational.available ? modelLayers : phase1Layers,
    specialTeams: leagueOnlyModel,
  });
  const result = predictCore(away, home, {
    ...predictionOptions,
    modelLayers: situational.available ? modelLayers : phase1Layers,
  });
  const signals = [...intelligence.signals,
    pressureSignal({ away, home, teamMetrics: data, layer: phase1.modelLayers.pressureMatchup })]
    .map((signal) => {
      const without = predictCore(away, home, { ...predictionOptions, modelLayers: {
        ...phase1Layers, [signal.layer]: { active: false, available: false, awayPoints: 0, homePoints: 0 },
        }, specialTeams: leagueOnlyModel });
      return explainMatchupSignal({ ...signal,
        homePoints: phase1.modelLayers[signal.layer].homePoints,
        awayPoints: phase1.modelLayers[signal.layer].awayPoints,
      }, phase1.continuousMargin - without.continuousMargin);
    });
  const situationalSignals = situational.signals.map((signal) => {
    const without = signal.available ? predictCore(away, home, { ...predictionOptions, specialTeams: leagueOnlyModel, modelLayers: {
      ...modelLayers, [signal.layer]: { active: false, available: false, awayPoints: 0, homePoints: 0 },
    } }) : evidenceResult;
    return explainSituationalSignal({ ...signal,
      homePoints: evidenceResult.modelLayers[signal.layer]?.homePoints || 0,
      awayPoints: evidenceResult.modelLayers[signal.layer]?.awayPoints || 0,
    }, evidenceResult.continuousMargin - without.continuousMargin);
  });
  const kickerAblation = predictCore(away, home, {
    ...predictionOptions,
    modelLayers: result.modelLayers,
    specialTeams: leagueOnlySpecialTeams(specialTeams),
  });
  const specialTeamsDiagnostics = buildSpecialTeamsDiagnostics(result, kickerAblation, specialTeams);
  return {
    ...result,
    away: { ...result.away, expectedPlayMix: playMix.away },
    home: { ...result.home, expectedPlayMix: playMix.home },
    specialTeams: specialTeamsDiagnostics,
    matchupIntelligence: {
      phase: 1,
      available: signals.some((signal) => signal.available) || situational.available,
      signals: [...signals, ...situationalSignals.filter((signal) => signal.available)], playMix,
      incrementalMargin: round3(result.continuousMargin - baseline.continuousMargin),
      maxPreSimulationMargin: 1,
      situational: { ...situational, signals: situationalSignals,
        finalMarginAblation: round3(evidenceResult.continuousMargin - phase1.continuousMargin),
        phase1Margin: phase1.continuousMargin },
      limitations: ["Explosives combine pass and rush.", "Pressure is a hit/sack proxy, not charted pressure or blitz performance.",
        "Separate passing/rushing success and neutral-situation tendency are unavailable.",
        "NFLverse metric-specific adjustment is distinct from the score-based Opponent-Network.",
        "Earlier team PBP versions are not immutable as-observed history; player mix requires proven pre-cutoff completions."],
    },
  };
}

export function buildModelInputEvidence(away, home, options = {}) {
  const espn = { provenance: getTeamRatingsHealth({ snapshot: options.espnSnapshot }),
    ...Object.fromEntries([["away", away], ["home", home]].map(([side, code]) => {
    const ratings = getTeamRatings(code, { snapshot: options.espnSnapshot });
    return [side, { team: code, source: ratings.source, available: ratings.available,
      fpi: ratings.espnFpi, efficiencies: ratings.efficiencies, record: ratings.record ?? null }];
  })) };
  return structuredClone({
    espn,
    nflverse: options.teamMetrics ? {
      source: options.teamMetrics.source,
      season: options.teamMetrics.season, week: options.teamMetrics.week,
      away: options.teamMetrics.away, home: options.teamMetrics.home,
      kickerProfiles: options.teamMetrics.kickerProfiles,
    } : null,
    opponentNetwork: options.opponentNetwork ?? null,
    personnel: options.personnelViews ?? null,
    context: { kickoff: options.kickoff ?? null, weather: options.weather ?? null,
      schedule: options.scheduleContext ?? null },
    diagnosticOnlyEspnFields: [
      "FPI rank", "trend", "FPI special teams", "efficiencies and efficiency ranks",
      "SOS", "remaining SOS", "AVGWP", "record",
    ],
    espnModelMapping: "Existing 75 + FPI component * 3 rating scale, bounded 50-100; no efficiency pre-blend",
  });
}

function buildSpecialTeamsDiagnostics(actual, leagueOnly, model) {
  const awayDelta = round3(actual.away.expectedPoints - leagueOnly.away.expectedPoints);
  const homeDelta = round3(actual.home.expectedPoints - leagueOnly.home.expectedPoints);
  const marginAblation = round3(actual.continuousMargin - leagueOnly.continuousMargin);
  const awayContribution = awayDelta;
  const homeContribution = homeDelta;
  const directionClear = Math.abs(marginAblation) >= 0.05;
  const details = {};
  const explanations = [];
  for (const [side, delta, contribution] of [
    ["away", awayDelta, awayContribution],
    ["home", homeDelta, homeContribution],
  ]) {
    const simulation = actual[side].specialTeamsSimulation || {};
    const kicker = model[side] || {};
    const teamName = TEAM_NAMES[actual[side].code] || actual[side].code;
    const teamPossessive = teamName.endsWith("s") ? `${teamName}'` : `${teamName}'s`;
    let explanation = null;
    if (simulation.fallbackActive) {
      explanation = `${teamPossessive} kicker performance is using the league-average fallback because Fourth Down could not verify enough point-in-time kicker data.`;
    } else if (directionClear && Math.abs(contribution) > 0 &&
        simulation.individualizedDataAvailable &&
        simulation.confidence >= KICKER_EXPLANATION_CONFIDENCE &&
        kicker.expectedKicker?.fullName) {
      const reliability = delta >= 0 ? "more reliable" : "less reliable";
      const effect = delta >= 0 ? "slightly increases" : "slightly reduces";
      explanation = `${kicker.expectedKicker.fullName} has been ${reliability} in the distance-adjusted kicking sample, which ${effect} ${teamPossessive} scoring expectation.`;
    }
    details[side] = {
      ...simulation,
      team: actual[side].code,
      expectedScoreDelta: delta,
      leagueFallbackExpectedPoints: round3(leagueOnly[side].expectedPoints),
      explanation,
    };
    if (explanation) explanations.push(explanation);
  }
  return {
    schemaVersion: model.schemaVersion || 1,
    source: model.source || "league-simulation-fallback",
    artifactAvailable: model.artifactAvailable === true,
    venue: model.venue || null,
    venueConfidence: model.venueConfidence || 0,
    venueSource: model.venueSource || "unresolved",
    weatherAvailable: model.weatherAvailable === true,
    weatherFallbackReason: model.weatherFallbackReason || null,
    away: details.away,
    home: details.home,
    predictedIncrementalEffect: {
      awayExpectedPoints: awayDelta,
      homeExpectedPoints: homeDelta,
      continuousMargin: marginAblation,
      awayWinProbability: round3(actual.awayWinProbability - leagueOnly.awayWinProbability),
      homeWinProbability: round3(actual.homeWinProbability - leagueOnly.homeWinProbability),
      leagueFallbackMargin: leagueOnly.continuousMargin,
      leagueFallbackAwayWinProbability: leagueOnly.awayWinProbability,
      leagueFallbackHomeWinProbability: leagueOnly.homeWinProbability,
    },
    explanation: explanations,
  };
}

function predictCore(awayCode, homeCode, options = {}, applyExternal = true) {
  const awayTeam = normalizeTeamCode(awayCode);
  const homeTeam = normalizeTeamCode(homeCode);

  const hfa = getHomeFieldAdvantage(homeTeam, awayTeam, {
    kickoff: options.kickoff,
    homeSplit: options.homeSplit,
    awaySplit: options.awaySplit,
  });

  const weatherImpact = computeWeatherImpact(options.weather);
  const rivalry = computeDivisionalRivalryImpact(awayTeam, homeTeam, options.rivalry);
  const schedule = computeScheduleImpact(options.scheduleContext);
  // 2026 season-to-date external factors. When active, the dynamic venue+travel
  // edge replaces the static hfa.total and the dynamic rest points replace the
  // static schedule points (full replacement, never additive).
  const external = applyExternal ? computeExternalAdjustments2026(EXTERNAL_FACTORS_2026, {
    away: awayTeam, home: homeTeam, kickoff: options.kickoff,
    weather: options.weather, week: options.week,
  }) : { active: false, reason: "Static baseline for combined external-factor cap" };
  const modelLayers = createModelLayers(options.modelLayers);
  const market = computeMarketProjection(options.market, options.week);
  const homeEdge = external?.active ? external.homeEdge : hfa.total;
  const ratingAdjustments = {
    away: getRatingAdjustment(awayTeam, homeTeam, 0, options.espnSnapshot),
    home: getRatingAdjustment(homeTeam, awayTeam, homeEdge, options.espnSnapshot),
  };
  const formBlend = buildTeamSpecificProjection(
    ratingAdjustments,
    modelLayers.scoringBaseline,
    market,
    options.week,
    awayTeam,
    homeTeam,
    options.espnSnapshot
  );
  const scheduleAwayPoints = external?.active ? external.restAwayPoints : schedule.awayPoints;
  const scheduleHomePoints = external?.active ? external.restHomePoints : schedule.homePoints;
  const weatherSplit = weatherPointsSplit(
    external,
    weatherImpact.coefficient,
    formBlend.away + scheduleAwayPoints,
    formBlend.home + scheduleHomePoints
  );
  const fourthDownAway = formBlend.away
    + scheduleAwayPoints
    + weatherSplit.away
    + modelLayers.awayPoints;
  const fourthDownHome = formBlend.home
    + scheduleHomePoints
    + weatherSplit.home
    + modelLayers.homePoints;
  const rivalryAdjusted = applyRivalryToExpectedPoints(
    clamp(fourthDownAway, 6, 45),
    clamp(fourthDownHome, 6, 45),
    rivalry
  );
  const adjustedExpected = scaleMargin(rivalryAdjusted);

  const playerLayer = modelLayers.playerRatings;
  const expectedPossessions = possessionsFromPaceLayer(modelLayers.pace);
  const specialTeams = options.specialTeams || createDefaultSpecialTeamsModel(awayTeam, homeTeam);
  let away = projectTeam(awayTeam, homeTeam, adjustedExpected.away, weatherImpact, {
    expectedPossessions,
    passingMultiplier: playerLayer.awayPassingMultiplier,
    rushingMultiplier: playerLayer.awayRushingMultiplier,
    fieldGoalOpportunityMultiplier: playerLayer.awayFieldGoalOpportunityMultiplier,
    seed: `${awayTeam}-${homeTeam}-${options.week || 1}-away`,
    kicker: specialTeams.away,
  }, options.espnSnapshot);
  let home = projectTeam(homeTeam, awayTeam, adjustedExpected.home, weatherImpact, {
    expectedPossessions,
    passingMultiplier: playerLayer.homePassingMultiplier,
    rushingMultiplier: playerLayer.homeRushingMultiplier,
    fieldGoalOpportunityMultiplier: playerLayer.homeFieldGoalOpportunityMultiplier,
    seed: `${awayTeam}-${homeTeam}-${options.week || 1}-home`,
    kicker: specialTeams.home,
  }, options.espnSnapshot);
  const uncappedMargin = Number(home.expectedPoints) - Number(away.expectedPoints);
  const staticBaseline = external?.active ? predictCore(awayCode, homeCode, options, false) : null;
  const externalMarginDelta = staticBaseline
    ? MARGIN_SCALE * capExternalMarginAdjustment((uncappedMargin - staticBaseline.continuousMargin) / MARGIN_SCALE) : 0;
  const continuousMargin = staticBaseline
    ? round3(staticBaseline.continuousMargin + externalMarginDelta)
    : uncappedMargin;
  if (staticBaseline) {
    const excess = uncappedMargin - staticBaseline.continuousMargin - externalMarginDelta;
    away.expectedPoints = round3(away.expectedPoints + excess / 2);
    home.expectedPoints = round3(away.expectedPoints + continuousMargin);
  }
  const probability = calculateWinProbability(continuousMargin, modelLayers, market);
  const favourite = probability.home > probability.away ? "home"
    : probability.away > probability.home ? "away" : null;
  const shownLeader = home.score > away.score ? "home" : away.score > home.score ? "away" : null;
  if (favourite && shownLeader && favourite !== shownLeader) {
    ({ away, home } = alignShownScore(away, home, favourite));
  }
  const projectedMargin = home.score - away.score;
  const projectedTie = home.score === away.score;
  let winner = null;
  if (!projectedTie) winner = home.score > away.score ? homeTeam : awayTeam;
  else if (probability.home > probability.away) winner = homeTeam;
  else if (probability.away > probability.home) winner = awayTeam;

  const baseModelMargin = staticBaseline?.continuousMargin ?? round3(continuousMargin);
  const baseWinner = baseModelMargin > 0 ? homeTeam : baseModelMargin < 0 ? awayTeam : null;
  const externalFactors2026 = {
    active: external?.active === true,
    reason: external?.active ? null : external?.reason || null,
    baseModelMargin,
    staticExternal: {
      homeFieldEdge: hfa.total,
      scheduleDifferential: schedule.differential,
      weatherCoefficient: weatherImpact.coefficient,
    },
    venue: external?.trace?.venue ?? null,
    travel: external?.trace?.travel ?? null,
    rest: external?.trace?.rest ?? null,
    weather: external?.trace?.weather
      ? { ...external.trace.weather, pointsIncrement: weatherSplit.increment }
      : null,
    totalExternalAdjustment: round3(externalMarginDelta),
    uncappedExternalAdjustment: staticBaseline ? round3(uncappedMargin - baseModelMargin) : 0,
    finalProjectedMargin: continuousMargin,
    winnerFlippedByExternal: Boolean(baseWinner && winner && baseWinner !== winner),
    baseWinner: baseWinner !== winner ? baseWinner : null,
    variance: computeVariance2026(EXTERNAL_FACTORS_2026, continuousMargin),
  };

  return {
    inputEvidence: options.inputEvidence,
    away: { code: awayTeam, ...away },
    home: { code: homeTeam, ...home },
    winner,
    projectedTie,
    continuousMargin: round3(continuousMargin),
    marginScale: MARGIN_SCALE,
    margin: Math.abs(projectedMargin),
    total: home.score + away.score,
    // The second opinion only decides how far to trust the pick; it never moves it.
    confidence: pickConfidence(probability.home, options.teamStrength?.margin),
    teamStrength: options.teamStrength ?? null,
    awayWinProbability: probability.away,
    homeWinProbability: probability.home,
    winnerWinProbability: winner === homeTeam ? probability.home : winner === awayTeam ? probability.away : 0.5,
    confidenceScore: probability.dataQuality,
    confidenceReasons: probability.reasons,
    homeField: hfa,
    weather: weatherImpact,
    rivalry,
    schedule,
    externalFactors2026,
    modelLayers,
    specialTeams,
    formBlend,
    market,
  };
}

export function computeMarketProjection(event, week = 1) {
  const neutral = {
    active: false,
    baseWeight: 0,
    effectiveWeight: 0,
    reliability: 0,
    booksUsed: 0,
    homeSpread: null,
    total: null,
    awayExpected: null,
    homeExpected: null,
  };
  if (!event || !Array.isArray(event.bookmakers)) return neutral;

  const spreads = [];
  const totals = [];
  const moneylineSpreads = [];
  const homeName = normalizeMarketName(event.home_team);
  const homeNickname = marketNickname(homeName);
  const isHome = (outcome) => {
    const outcomeName = normalizeMarketName(outcome?.name);
    return outcomeName === homeName || (homeNickname && marketNickname(outcomeName) === homeNickname);
  };

  for (const bookmaker of event.bookmakers) {
    const markets = Array.isArray(bookmaker?.markets) ? bookmaker.markets : [];
    const spreadMarket = markets.find((market) => market.key === "spreads");
    const totalMarket = markets.find((market) => market.key === "totals");
    const homeOutcome = spreadMarket?.outcomes?.find((outcome) => {
      const outcomeName = normalizeMarketName(outcome.name);
      return outcomeName === homeName || (
        homeNickname && marketNickname(outcomeName) === homeNickname
      );
    });
    const totalOutcome = totalMarket?.outcomes?.find(
      (outcome) => ["over", "under"].includes(String(outcome.name || "").toLowerCase())
    );
    const spread = nullableNum(homeOutcome?.point);
    const total = nullableNum(totalOutcome?.point);
    if (spread != null) spreads.push(spread);
    if (total != null) totals.push(total);
    const moneyline = moneylineHomeSpread(markets.find((market) => market.key === "h2h"), isHome);
    if (moneyline != null) moneylineSpreads.push(moneyline);
  }

  // Spreads are often posted after moneylines and totals; until then the moneyline gives
  // the bookmaker's margin (within 0.67 points on 68 games that had both).
  const spreadFromMoneyline = !spreads.length && moneylineSpreads.length > 0;
  if ((!spreads.length && !spreadFromMoneyline) || !totals.length) return neutral;
  const homeSpread = spreadFromMoneyline ? median(moneylineSpreads) : median(spreads);
  const total = median(totals);
  if (total < 20 || total > 90 || Math.abs(homeSpread) > 30) return neutral;

  const booksUsed = Math.min(spreadFromMoneyline ? moneylineSpreads.length : spreads.length, totals.length);
  const reliability = booksUsed >= 5
    ? 1
    : booksUsed >= 3
      ? 0.9
      : booksUsed === 2
        ? 0.8
        : 0.65;
  const baseWeight = marketWeightForWeek(week);
  const effectiveWeight = baseWeight * reliability * (spreadFromMoneyline ? MONEYLINE_SPREAD_RELIABILITY : 1);

  return {
    active: effectiveWeight > 0,
    baseWeight: round3(baseWeight),
    effectiveWeight: round3(effectiveWeight),
    reliability: round3(reliability),
    booksUsed,
    spreadSource: spreadFromMoneyline ? "moneyline" : "spread",
    homeSpread: round3(homeSpread),
    total: round3(total),
    awayExpected: round3((total + homeSpread) / 2),
    homeExpected: round3((total - homeSpread) / 2),
  };
}

// Bookmaker margin implied by a no-vig moneyline: spread = -scale * logit(home win chance).
const MONEYLINE_SPREAD_SCALE = 6.9;
const MONEYLINE_SPREAD_RELIABILITY = 0.9;
function moneylineDecimal(price) {
  const value = Number(price);
  if (!Number.isFinite(value)) return null;
  if (value > 1 && value < 100) return value;
  if (value >= 100) return 1 + value / 100;
  if (value <= -100) return 1 + 100 / -value;
  return null;
}
function moneylineHomeSpread(market, isHome) {
  const outcomes = Array.isArray(market?.outcomes) ? market.outcomes : [];
  if (outcomes.length !== 2) return null;
  const home = outcomes.find(isHome), away = outcomes.find((outcome) => outcome !== home);
  const homeOdds = moneylineDecimal(home?.price), awayOdds = moneylineDecimal(away?.price);
  if (!home || !away || !homeOdds || !awayOdds) return null;
  const homeChance = (1 / homeOdds) / (1 / homeOdds + 1 / awayOdds);
  if (!(homeChance > 0.01 && homeChance < 0.99)) return null;
  return -MONEYLINE_SPREAD_SCALE * Math.log(homeChance / (1 - homeChance));
}

function buildTeamSpecificProjection(
  ratingAdjustments,
  scoringBaseline,
  market,
  week,
  awayCode,
  homeCode,
  espnSnapshot
) {
  const awayExpected = nullableNum(scoringBaseline?.awayExpected);
  const homeExpected = nullableNum(scoringBaseline?.homeExpected);

  const awayGamesUsed =
    Number(
      scoringBaseline?.gamesUsed?.away ??
      scoringBaseline?.gamesUsed
    ) || 0;

  const homeGamesUsed =
    Number(
      scoringBaseline?.gamesUsed?.home ??
      scoringBaseline?.gamesUsed
    ) || 0;

  const sampleGames = Math.max(
    0,
    Math.min(awayGamesUsed, homeGamesUsed)
  );

  const sampleReliability = clamp(
    Math.min(sampleGames / 4, 1) * currentSeasonWeightForWeek(week),
    0,
    0.9
  );

  const marketWeight = market?.active
    ? clamp(market.effectiveWeight, 0, 0.4)
    : 0;

  const hasTeamProjection =
    scoringBaseline?.active &&
    awayExpected != null &&
    homeExpected != null &&
    sampleGames > 0;

  let awayBase;
  let homeBase;
  let source;

  if (hasTeamProjection) {
    const awayFallback = market?.active
      ? market.awayExpected
      : getRatingOnlyScoringLevel(awayCode, homeCode, espnSnapshot);

    const homeFallback = market?.active
      ? market.homeExpected
      : getRatingOnlyScoringLevel(homeCode, awayCode, espnSnapshot);

    const awayTeamLevel =
      awayExpected * sampleReliability +
      awayFallback * (1 - sampleReliability);

    const homeTeamLevel =
      homeExpected * sampleReliability +
      homeFallback * (1 - sampleReliability);

    awayBase = market?.active
      ? awayTeamLevel * (1 - marketWeight) +
        market.awayExpected * marketWeight
      : awayTeamLevel;

    homeBase = market?.active
      ? homeTeamLevel * (1 - marketWeight) +
        market.homeExpected * marketWeight
      : homeTeamLevel;

    source = "current-season team scoring";
  } else if (market?.active) {
    awayBase = market.awayExpected;
    homeBase = market.homeExpected;
    source = "market-implied team totals";
  } else {
    awayBase = getRatingOnlyScoringLevel(awayCode, homeCode, espnSnapshot);
    homeBase = getRatingOnlyScoringLevel(homeCode, awayCode, espnSnapshot);
    source = "team-rating scoring fallback";
  }

  return {
    active: true,
    source,
    week: Number(week) || 1,
    weight: round3(sampleReliability),
    configuredWeight: 1,
    sampleReliability: round3(sampleReliability),
    marketWeight: round3(marketWeight),
    gamesUsed: {
      away: awayGamesUsed,
      home: homeGamesUsed,
    },
    ratingAdjustmentAway: round3(ratingAdjustments.away),
    ratingAdjustmentHome: round3(ratingAdjustments.home),
    formAway: awayExpected,
    formHome: homeExpected,
    away: clamp(
      awayBase + ratingAdjustments.away,
      3,
      48
    ),
    home: clamp(
      homeBase + ratingAdjustments.home,
      3,
      48
    ),
  };
}

function currentSeasonWeightForWeek(week) {
  const value = Math.max(1, Number(week) || 1);
  if (value <= 1) return 0;
  if (value === 2) return 0.30;
  if (value === 3) return 0.45;
  if (value === 4) return 0.60;
  if (value === 5) return 0.75;
  if (value === 6) return 0.85;
  return 0.90;
}

function blendMarketProjection(model, market) {
  if (!market?.active) return model;
  const weight = market.effectiveWeight;
  return {
    away: clamp(model.away * (1 - weight) + market.awayExpected * weight, 6, 45),
    home: clamp(model.home * (1 - weight) + market.homeExpected * weight, 6, 45),
  };
}

function marketWeightForWeek(week) {
  const value = Math.max(1, Number(week) || 1);
  if (value === 1) return 0.40;
  if (value <= 3) return 0.30;
  if (value === 4) return 0.20;
  if (value === 5) return 0.15;
  if (value === 6) return 0.10;
  return 0.10;
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function normalizeMarketName(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function marketNickname(value) {
  const name = normalizeMarketName(value);
  const nicknames = [
    "cardinals", "falcons", "ravens", "bills", "panthers", "bears",
    "bengals", "browns", "cowboys", "broncos", "lions", "packers",
    "texans", "colts", "jaguars", "chiefs", "raiders", "chargers",
    "rams", "dolphins", "vikings", "patriots", "saints", "giants",
    "jets", "eagles", "steelers", "49ers", "seahawks", "buccaneers",
    "titans", "commanders"
  ];
  return nicknames.find((nickname) => name === nickname || name.endsWith(nickname)) || "";
}

export function computeScheduleImpact(context) {
  const neutral = {
    active: false,
    awayPoints: 0,
    homePoints: 0,
    differential: 0,
    summary: "No schedule adjustment",
    awayReasons: [],
    homeReasons: [],
  };

  if (!context?.away || !context?.home) return neutral;

  const away = computeTeamSchedulePoints(context.away);
  const home = computeTeamSchedulePoints(context.home);

  // Relative rest is more informative than independently rewarding both teams.
  // Apply a conservative differential adjustment and cap the whole layer.
  const awayRest = nullableNum(context.away.daysRest);
  const homeRest = nullableNum(context.home.daysRest);
  const restDifferential =
    awayRest == null || homeRest == null ? 0 : homeRest - awayRest;

  let relativeHome = 0;
  if (Math.abs(restDifferential) >= 7) relativeHome = Math.sign(restDifferential) * 0.8;
  else if (Math.abs(restDifferential) >= 3) relativeHome = Math.sign(restDifferential) * 0.4;

  const awayPoints = clamp(away.points - relativeHome / 2, -1.5, 1.5);
  const homePoints = clamp(home.points + relativeHome / 2, -1.5, 1.5);
  const differential = homePoints - awayPoints;
  const reasons = [...away.reasons.map((reason) => `Away: ${reason}`), ...home.reasons.map((reason) => `Home: ${reason}`)];

  if (relativeHome > 0) reasons.push(`Home has ${Math.abs(restDifferential)} more rest days`);
  if (relativeHome < 0) reasons.push(`Away has ${Math.abs(restDifferential)} more rest days`);

  return {
    active: Math.abs(awayPoints) > 0.001 || Math.abs(homePoints) > 0.001,
    awayPoints: round3(awayPoints),
    homePoints: round3(homePoints),
    differential: round3(differential),
    restDifferentialDays: restDifferential,
    summary: reasons.length ? `${reasons.join(" · ")} (${formatSigned(differential)} pts toward home)` : "Balanced rest and schedule",
    awayReasons: away.reasons,
    homeReasons: home.reasons,
  };
}

function computeTeamSchedulePoints(team) {
  let points = 0;
  const reasons = [];
  const daysRest = nullableNum(team?.daysRest);
  const roadRun = num(team?.consecutiveRoadGamesIncludingCurrent, 0);

  if (daysRest != null && daysRest <= 4) {
    points -= 0.7;
    reasons.push("very short week");
  } else if (daysRest === 5) {
    points -= 0.4;
    reasons.push("short week");
  } else if (daysRest != null && daysRest >= 12) {
    points += 0.6;
    reasons.push("post-bye rest");
  } else if (daysRest != null && daysRest >= 9) {
    points += 0.3;
    reasons.push("extended rest");
  }

  if (roadRun >= 3) {
    points -= 0.4;
    reasons.push(`${roadRun}th consecutive road game`);
  } else if (roadRun === 2) {
    points -= 0.2;
    reasons.push("second consecutive road game");
  }

  return { points: clamp(points, -1.1, 0.8), reasons };
}

// Neutral extension points for the next data-backed phases. Nothing here changes
// a score until a future layer supplies explicit homePoints or awayPoints.
export function createModelLayers(input = {}) {
  const layerNames = [
    "quarterback",
    "rosterHealth",
    "specialTeams",
    "playerRatings",
    "opponentNetwork",
    "playByPlayEfficiency",
    "opponentAdjustedEfficiency",
    "successRate",
    "scoringBaseline",
    "turnoverRegression",
    "redZone",
    "explosivePlays",
    "earlyDownEpa",
    "schemeMatchup",
    "passProtection",
    "pressureMatchup",
    "offensiveLineContinuity",
    "coverageMatchup",
    "driveEfficiency",
    "situationalEfficiency",
    "snapParticipation",
    "expectedLineup",
    "pace",
    ...CORRELATED_MATCHUP_LAYERS,
    ...SITUATIONAL_MATCHUP_LAYERS,
  ];

  const totalMovingLayers = new Set(["scoringBaseline", "pace"]);
  // Missing players are measured in points from past games (src/services/fourthDownRatings.js),
  // and an elite quarterback out costs about 9, so these two keep a wider limit and sit
  // outside the shared limit on the evidence layers.
  const personnelLayers = new Set(["quarterback", "rosterHealth"]);
  const layers = Object.fromEntries(
    layerNames.map((name) => {
      const normalised = name === "specialTeams"
        ? normaliseModelLayer(null)
        : personnelLayers.has(name) ? scalePersonnelLayer(normaliseModelLayer(input?.[name], 2 * PERSONNEL_EDGE_LIMIT))
          : normaliseModelLayer(input?.[name]);
      return [name, totalMovingLayers.has(name) ? normalised
        : centreComparativeLayer(normalised, personnelLayers.has(name) ? PERSONNEL_EDGE_LIMIT : LAYER_EDGE_LIMIT)];
    })
  );
  layers.specialTeams = {
    ...layers.specialTeams,
    active: false,
    available: false,
    awayPoints: 0,
    homePoints: 0,
    confidence: 0,
    reasons: ["Kicker performance is represented in the scoring simulation"],
  };

  return {
    ...layers,
    awayPoints: round3(sideTotal(layers, layerNames, personnelLayers, "awayPoints")),
    homePoints: round3(sideTotal(layers, layerNames, personnelLayers, "homePoints")),
  };
}

const LAYER_EDGE_LIMIT = 2.5;
const PERSONNEL_EDGE_LIMIT = 6;
const LAYER_TOTAL_LIMIT = 7.5;
// The scoring simulation delivers on average 87% of a layer's points to the final margin
// (measured over eight matchups and costs of 2 to 9 points). Missing-player costs are measured
// in real points of margin, so they are scaled up to keep their size against the other layers;
// the whole margin, missing players included, is then scaled by MARGIN_SCALE.
export const PERSONNEL_PASS_THROUGH = 0.87;

function scalePersonnelLayer(layer) {
  return { ...layer, awayPoints: layer.awayPoints / PERSONNEL_PASS_THROUGH, homePoints: layer.homePoints / PERSONNEL_PASS_THROUGH };
}

function sideTotal(layers, names, personnel, side) {
  const evidence = names.filter((name) => !personnel.has(name)).reduce((total, name) => total + layers[name][side], 0);
  const missing = names.filter((name) => personnel.has(name)).reduce((total, name) => total + layers[name][side], 0);
  return clamp(evidence, -LAYER_TOTAL_LIMIT, LAYER_TOTAL_LIMIT) + clamp(missing, -PERSONNEL_EDGE_LIMIT, PERSONNEL_EDGE_LIMIT);
}

function centreComparativeLayer(layer, limit = LAYER_EDGE_LIMIT) {
  const edge = clamp((layer.homePoints - layer.awayPoints) / 2, -limit, limit);
  return {
    ...layer,
    awayPoints: round3(-edge),
    homePoints: round3(edge),
  };
}

function normaliseModelLayer(layer, limit = 7.5) {
  return {
    active: Boolean(layer?.active),
    available: layer?.available !== false,
    awayPoints: clamp(num(layer?.awayPoints, 0), -limit, limit),
    homePoints: clamp(num(layer?.homePoints, 0), -limit, limit),
    confidence: clamp(num(layer?.confidence, 0), 0, 1),
    reasons: Array.isArray(layer?.reasons) ? layer.reasons : [],
    awayPassingMultiplier: clamp(num(layer?.awayPassingMultiplier, 1), 0.8, 1.2),
    homePassingMultiplier: clamp(num(layer?.homePassingMultiplier, 1), 0.8, 1.2),
    awayRushingMultiplier: clamp(num(layer?.awayRushingMultiplier, 1), 0.8, 1.2),
    homeRushingMultiplier: clamp(num(layer?.homeRushingMultiplier, 1), 0.8, 1.2),
    awayFieldGoalOpportunityMultiplier: clamp(num(layer?.awayFieldGoalOpportunityMultiplier, 1), 0.8, 1.2),
    homeFieldGoalOpportunityMultiplier: clamp(num(layer?.homeFieldGoalOpportunityMultiplier, 1), 0.8, 1.2),
    awayExpected: nullableNum(layer?.awayExpected),
    homeExpected: nullableNum(layer?.homeExpected),
    leagueAverage: nullableNum(layer?.leagueAverage),
    gamesUsed: layer?.gamesUsed || null,
  };
}

export function computeDivisionalRivalryImpact(awayCode, homeCode, context = {}) {
  const awayTeam = normalizeTeamCode(awayCode);
  const homeTeam = normalizeTeamCode(homeCode);
  const awayDivision = TEAM_DIVISION[awayTeam] || null;
  const homeDivision = TEAM_DIVISION[homeTeam] || null;
  const isDivisional = Boolean(awayDivision && awayDivision === homeDivision);

  if (!isDivisional) {
    return {
      active: false,
      isDivisional: false,
      division: null,
      marginCompressionPoints: 0,
      meetingNumber: 0,
      description: "Non-divisional matchup",
    };
  }

  const meetingNumber = Number(context?.meetingNumber) === 2 ? 2 : 1;
  const previousMargin = Math.abs(Number(context?.previousMargin) || 0);
  const closePreviousMeeting = meetingNumber === 2 && previousMargin > 0 && previousMargin <= 3;

  // The base adjustment is evidence-led. The small second-meeting and close-game
  // additions are deliberately capped until Fourth Down trains its own history.
  const contextualAddition = meetingNumber === 2 ? 0.2 : 0;
  const closeGameAddition = closePreviousMeeting ? 0.2 : 0;
  const marginCompressionPoints = clamp(
    DIVISIONAL_MARGIN_COMPRESSION_POINTS + contextualAddition + closeGameAddition,
    0,
    1.6
  );

  return {
    active: true,
    isDivisional: true,
    division: awayDivision,
    marginCompressionPoints: round3(marginCompressionPoints),
    meetingNumber,
    closePreviousMeeting,
    description: `${awayDivision} divisional rivalry`,
  };
}

function applyRivalryToExpectedPoints(awayExpected, homeExpected, rivalry) {
  if (!rivalry?.active) return { away: awayExpected, home: homeExpected };

  const midpoint = (awayExpected + homeExpected) / 2;
  const originalMargin = Math.abs(homeExpected - awayExpected);
  const adjustedMargin = Math.max(0, originalMargin - rivalry.marginCompressionPoints);
  const homeIsFavourite = homeExpected >= awayExpected;

  return homeIsFavourite
    ? { away: midpoint - adjustedMargin / 2, home: midpoint + adjustedMargin / 2 }
    : { away: midpoint + adjustedMargin / 2, home: midpoint - adjustedMargin / 2 };
}

// Conservative public-evidence starting model. Coefficients are isolated here
// so they can later be replaced by values fitted from nflverse play-by-play.
export function computeWeatherImpact(weather) {
  const neutral = {
    active: false,
    dome: false,
    coefficient: 1,
    severity: "None",
    conditions: [],
    passingTD: 1,
    rushingTD: 1,
    defensiveTD: 1,
    fieldGoals: 1,
    extraPoints: 1,
    twoPoint: 1,
    passRatioShift: 0,
    turnoverRisk: 1,
  };

  if (!weather) return neutral;
  if (weather.dome) return { ...neutral, dome: true };
  if (weather.weatherAvailable === false) return {
    ...neutral, weatherAvailable: false, fallbackActive: true,
    fallbackReason: weather.fallbackReason || "Weather measurements unavailable",
    weatherSource: weather.weatherSource ?? null,
  };
  if (typeof weather !== "object" || Array.isArray(weather)) {
    throw new Error("Malformed available outdoor weather: expected measurement object");
  }
  const measurementFields = ["windSpeed", "windGust", "rain", "precipitation", "maxHourlyRain",
    "snowfall", "temperature", "humidity", "visibility", "weatherCode"];
  for (const field of measurementFields) {
    if (weather[field] !== undefined && weather[field] !== null &&
        (typeof weather[field] !== "number" || !Number.isFinite(weather[field]))) {
      throw new Error(`Malformed available outdoor weather: ${field} must be finite`);
    }
  }
  if (weather.weatherAvailable === true) {
    for (const field of ["windSpeed", "temperature"]) {
      if (!Number.isFinite(weather[field])) throw new Error(`Malformed available outdoor weather: missing ${field}`);
    }
    if (!Number.isFinite(weather.rain) && !Number.isFinite(weather.precipitation)) {
      throw new Error("Malformed available outdoor weather: missing rain/precipitation");
    }
  }

  const windKmh = num(weather.windSpeed, 0);
  const gustKmh = Math.max(windKmh, num(weather.windGust, windKmh));
  const windMph = windKmh * 0.621371;
  const gustMph = gustKmh * 0.621371;
  const rain = Math.max(0, num(weather.rain, num(weather.precipitation, 0)));
  const peakRain = Math.max(0, num(weather.maxHourlyRain, 0));
  const snow = Math.max(0, num(weather.snowfall, 0));
  const tempC = nullableNum(weather.temperature);
  const humidity = num(weather.humidity, 0);
  const visibilityKm = nullableNum(weather.visibility) == null
    ? null
    : Number(weather.visibility) / 1000;
  const code = num(weather.weatherCode, 0);

  const windLoad = clamp((windMph - 10) / 15, 0, 1.35);
  const gustLoad = clamp((gustMph - Math.max(18, windMph)) / 20, 0, 1);
  const rainLoad = clamp(Math.max(rain / 8, peakRain / 3), 0, 1.25);
  const snowLoad = clamp(snow / 4, 0, 1.25);
  const lowVisibilityLoad = visibilityKm == null ? 0 : clamp((8 - visibilityKm) / 7, 0, 1);
  const extremeHeatLoad = tempC == null ? 0 : clamp((tempC - 32) / 8, 0, 1);
  const extremeColdLoad = tempC == null ? 0 : clamp((-7 - tempC) / 13, 0, 1);
  const humidHeatLoad = extremeHeatLoad * clamp((humidity - 65) / 25, 0, 1);
  const thunderLoad = code >= 95 && code <= 99 ? 1 : 0;

  const windRain = windLoad * rainLoad;
  const windSnow = windLoad * snowLoad;
  const coldWind = extremeColdLoad * windLoad;
  const precipVisibility = Math.max(rainLoad, snowLoad) * lowVisibilityLoad;

  const passingTD = expClamp(
    -0.065 * windLoad - 0.025 * gustLoad - 0.025 * rainLoad - 0.045 * snowLoad
    -0.035 * windRain - 0.05 * windSnow - 0.015 * lowVisibilityLoad,
    0.78, 1
  );

  const rushingTD = expClamp(
    -0.01 * snowLoad - 0.01 * extremeHeatLoad + 0.008 * Math.max(rainLoad, windLoad),
    0.95, 1.02
  );

  const fieldGoals = expClamp(
    -0.08 * windLoad - 0.05 * gustLoad - 0.025 * rainLoad - 0.05 * snowLoad
    -0.055 * windRain - 0.07 * windSnow - 0.025 * coldWind,
    0.68, 1
  );

  const extraPoints = expClamp(
    -0.025 * windLoad - 0.015 * gustLoad - 0.012 * rainLoad - 0.025 * snowLoad
    -0.02 * windRain - 0.025 * windSnow,
    0.86, 1
  );

  const twoPoint = expClamp(
    -0.035 * windLoad - 0.02 * rainLoad - 0.04 * snowLoad - 0.02 * lowVisibilityLoad,
    0.84, 1
  );

  const turnoverRisk = expClamp(
    0.035 * windLoad + 0.05 * rainLoad + 0.075 * snowLoad + 0.035 * windRain
    +0.045 * windSnow + 0.025 * precipVisibility,
    1, 1.25
  );

  const defensiveTD = clamp(1 + (turnoverRisk - 1) * 0.35, 1, 1.09);
  const passRatioShift = clamp(
    0.025 * windLoad + 0.018 * rainLoad + 0.03 * snowLoad + 0.015 * thunderLoad,
    0, 0.09
  );

  // Weighted scoring coefficient for display and overall model diagnostics.
  const coefficient = clamp(
    0.58 * passingTD + 0.22 * rushingTD + 0.15 * fieldGoals + 0.05 * extraPoints
      -0.012 * thunderLoad -0.008 * humidHeatLoad,
    0.78, 1
  );

  const conditions = [];
  if (windLoad > 0) conditions.push("Wind");
  if (rainLoad > 0.05) conditions.push("Rain");
  if (snowLoad > 0.05) conditions.push("Snow");
  if (lowVisibilityLoad > 0) conditions.push("Low visibility");
  if (extremeHeatLoad > 0) conditions.push("Extreme heat");
  if (extremeColdLoad > 0) conditions.push("Extreme cold");
  if (thunderLoad) conditions.push("Thunderstorm");

  const reduction = 1 - coefficient;
  const severity = reduction >= 0.12 ? "Severe" : reduction >= 0.07 ? "High" : reduction >= 0.03 ? "Moderate" : conditions.length ? "Low" : "None";

  const impact = {
    active: conditions.length > 0,
    dome: false,
    coefficient: round3(coefficient),
    severity,
    conditions,
    passingTD: round3(passingTD),
    rushingTD: round3(rushingTD),
    defensiveTD: round3(defensiveTD),
    fieldGoals: round3(fieldGoals),
    extraPoints: round3(extraPoints),
    twoPoint: round3(twoPoint),
    passRatioShift: round3(passRatioShift),
    turnoverRisk: round3(turnoverRisk),
  };
  assertFiniteSimulation(impact, "available outdoor weather impact");
  return impact;
}

function assertFiniteSimulation(value, path) {
  for (const [field, item] of Object.entries(value)) {
    if (typeof item === "number" && !Number.isFinite(item)) {
      throw new Error(`Non-finite ${path}.${field}`);
    }
    if (item && typeof item === "object") assertFiniteSimulation(item, `${path}.${field}`);
  }
}

function scaleMargin(expected) {
  const midpoint = (expected.away + expected.home) / 2;
  return {
    away: midpoint + (expected.away - midpoint) * MARGIN_SCALE,
    home: midpoint + (expected.home - midpoint) * MARGIN_SCALE,
  };
}

function modelRating(rawFpi) {
  return rawFpi == null ? RATING_BASELINE
    : Math.round(clamp(RATING_BASELINE + rawFpi * FPI_MODEL_SCALE, 50, 100));
}

function getRatingAdjustment(code, oppCode, homeEdge, snapshot) {
  const ratings = getTeamRatings(code, { snapshot });
  const opponent = getTeamRatings(oppCode, { snapshot });
  const offense = modelRating(ratings.espnFpi?.offense);
  const defense = modelRating(opponent.espnFpi?.defense);
  const overall = modelRating(ratings.espnFpi?.overall);
  const opponentOverall = modelRating(opponent.espnFpi?.overall);

  return clamp(
    (offense - defense) * 0.1 +
      (overall - opponentOverall) * 0.04 +
      num(homeEdge, 0),
    -4,
    4
  );
}

function getRatingOnlyScoringLevel(code, oppCode, snapshot) {
  const ratings = getTeamRatings(code, { snapshot });
  const opponent = getTeamRatings(oppCode, { snapshot });
  const offense = modelRating(ratings.espnFpi?.offense);
  const defense = modelRating(opponent.espnFpi?.defense);

  return clamp(
    8 + offense * 0.22 - (defense - RATING_BASELINE) * 0.1,
    6,
    42
  );
}

function possessionsFromPaceLayer(layer) {
  const totalShift = num(layer?.awayPoints, 0) + num(layer?.homePoints, 0);
  return clamp(10.7 + totalShift * 0.75, 9.2, 12.8);
}
function projectTeam(code, oppCode, calibratedPoints, weatherImpact, playerImpact = {}, snapshot) {
  const ratings = getTeamRatings(code, { snapshot });
  const opponent = getTeamRatings(oppCode, { snapshot });
  const passRatio = clamp(BASE_PASS_RATIO - weatherImpact.passRatioShift, 0.45, 0.6);

  return buildScoringEvents(
    calibratedPoints,
    ratings,
    opponent,
    passRatio,
    weatherImpact,
    playerImpact
  );
}

function buildScoringEvents(
  calibratedPoints,
  ratings,
  opponent,
  passRatio,
  weather,
  playerImpact
) {
  const offenseRating = modelRating(ratings.espnFpi?.offense);
  const opponentDefense = modelRating(opponent.espnFpi?.defense);
  const ownDefense = modelRating(ratings.espnFpi?.defense);
  const opponentOffense = modelRating(opponent.espnFpi?.offense);
  const matchupEdge = offenseRating - opponentDefense;
  const defensiveEdge = ownDefense - opponentOffense;

  const expectedPossessions = clamp(
    num(playerImpact.expectedPossessions, 10.7),
    9.2,
    12.8
  );

  const fieldGoalAttemptRate =
    clamp(
      0.15 - matchupEdge * 0.001,
      0.07,
      0.24
    ) *
    num(playerImpact.fieldGoalOpportunityMultiplier, 1);

  const kicker = playerImpact.kicker || createDefaultSpecialTeamsModel("AWAY", "HOME").away;
  const fieldGoalDistanceShares = normalizedKickShares(kicker.leagueRates?.fieldGoals);
  const fieldGoalRatesByBucket = Object.fromEntries(
    Object.entries(kicker.fieldGoals || {}).map(([bucket, value]) => [
      bucket,
      clamp(num(value.rate, 0.84) * weather.fieldGoals, 0.05, 0.995),
    ])
  );
  const fieldGoalMakeRate = Object.entries(fieldGoalDistanceShares).reduce(
    (sum, [bucket, share]) => sum + share * num(fieldGoalRatesByBucket[bucket], 0.84), 0
  );
  const leagueFieldGoalRate = Object.entries(kicker.leagueRates?.fieldGoals || {})
    .reduce((sum, [bucket, value]) =>
      sum + num(value.attemptShare, 0) * num(value.rate, 0.84), 0) || 0.84;
  const leagueExtraPointRate = num(kicker.leagueRates?.extraPoints?.rate, 0.94);
  const extraPointMakeRate = clamp(
    num(kicker.extraPoints?.posteriorRate, 0.94) * weather.extraPoints, 0.05, 0.995
  );

  const passingShare = clamp(
    passRatio * num(playerImpact.passingMultiplier, 1),
    0.42,
    0.72
  );
  const rushingShareRaw =
    (1 - passRatio) * num(playerImpact.rushingMultiplier, 1);
  const totalTouchdownShare = passingShare + rushingShareRaw;
  const passingTouchdownShare = passingShare / totalTouchdownShare;

  const defensiveTouchdownRate = clamp(
    0.055 + defensiveEdge * 0.0018,
    0.018,
    0.105
  );

  const expectedFieldGoalPoints =
    expectedPossessions *
    fieldGoalAttemptRate *
    leagueFieldGoalRate *
    3;

  const expectedDefensivePoints =
    defensiveTouchdownRate *
    (6 + leagueExtraPointRate);

  const touchdownDriveRate = clamp(
    (
      calibratedPoints -
      expectedFieldGoalPoints -
      expectedDefensivePoints
    ) /
      Math.max(
        1,
        expectedPossessions *
          (6 + leagueExtraPointRate)
      ),
    0.035,
    0.5
  );

  const rawExpectedPoints =
    expectedPossessions * touchdownDriveRate *
      (6 + leagueExtraPointRate) +
    expectedPossessions * fieldGoalAttemptRate *
      leagueFieldGoalRate * 3 +
    defensiveTouchdownRate * (6 + leagueExtraPointRate);

  const calibrationScale = clamp(
    calibratedPoints / Math.max(1, rawExpectedPoints),
    0.65,
    1.45
  );

  const calibratedTouchdownRate = clamp(
    touchdownDriveRate * Math.pow(calibrationScale, 0.72),
    0.09,
    0.39
  );
  const calibratedFieldGoalRate = clamp(
    fieldGoalAttemptRate * Math.pow(calibrationScale, 0.45),
    0.07,
    0.24
  );

  const simulations = simulateScoringOutcomes({
    count: 4000,
    seed: playerImpact.seed || `${offenseRating}-${opponentDefense}-${calibratedPoints}`,
    expectedPossessions,
    touchdownDriveRate: calibratedTouchdownRate,
    fieldGoalAttemptRate: calibratedFieldGoalRate,
    passingTouchdownShare,
    fieldGoalRatesByBucket,
    fieldGoalDistanceShares,
    extraPointMakeRate,
    defensiveTouchdownRate,
  });

  const representative = selectRepresentativeSimulation(
    simulations,
    calibratedPoints
  );
  const expectedPoints =
    simulations.reduce((total, result) => total + result.score, 0) /
    simulations.length;
  const expectedFieldGoals = simulations.reduce((total, result) => total + result.fieldGoals, 0) /
    simulations.length;
  const expectedFieldGoalAttempts = simulations.reduce((total, result) =>
    total + result.fieldGoalAttempts, 0) / simulations.length;
  const expectedExtraPoints = simulations.reduce((total, result) => total + result.extraPoints, 0) /
    simulations.length;
  const expectedFieldGoalAttemptsByBucket = Object.fromEntries(
    Object.keys(fieldGoalDistanceShares).map((bucket) => [bucket, round3(
      simulations.reduce((sum, result) =>
        sum + (result.fieldGoalAttemptsByBucket[bucket] || 0), 0) / simulations.length
    )])
  );

  const result = {
    ...representative,
    expectedPoints: round3(expectedPoints),
    expectedPossessions: round3(expectedPossessions),
    specialTeamsSimulation: {
      expectedFieldGoalAttempts: round3(expectedFieldGoalAttempts),
      expectedFieldGoalAttemptsByBucket,
      expectedFieldGoals: round3(expectedFieldGoals),
      expectedExtraPoints: round3(expectedExtraPoints),
      fieldGoalAttemptRate: round3(calibratedFieldGoalRate),
      expectedFieldGoalMakeRate: round3(fieldGoalMakeRate),
      fieldGoalRatesByBucket: Object.fromEntries(Object.entries(fieldGoalRatesByBucket)
        .map(([bucket, rate]) => [bucket, round3(rate)])),
      fieldGoalDistanceShares: Object.fromEntries(Object.entries(fieldGoalDistanceShares)
        .map(([bucket, share]) => [bucket, round3(share)])),
      extraPointMakeRate: round3(extraPointMakeRate),
      fieldGoalWeatherMultiplier: weather.fieldGoals,
      extraPointWeatherMultiplier: weather.extraPoints,
      individualizedDataAvailable: kicker.individualizedDataAvailable === true,
      confidence: num(kicker.sampleConfidence, 0),
      sampleConfidence: num(kicker.sampleConfidence, 0),
      expectedKicker: kicker.expectedKicker || null,
      availabilityStatus: kicker.availabilityStatus || "Unknown",
      availabilityFactor: kicker.availabilityFactor ?? 1,
      unavailableKicker: kicker.unavailableKicker || null,
      identityConfidence: kicker.identityConfidence || 0,
      identityProvenance: kicker.identityProvenance || null,
      selectionReason: kicker.selectionReason || null,
      profileAvailable: kicker.profileAvailable === true,
      fallbackActive: kicker.fallbackActive !== false,
      unavailableReason: kicker.unavailableReason || null,
      performanceSeason: kicker.performanceSeason || null,
      performanceWeek: kicker.performanceWeek || null,
      performanceCutoff: kicker.performanceCutoff || null,
      fieldGoalProfile: kicker.fieldGoals || null,
      extraPointProfile: kicker.extraPoints || null,
      gamesRepresented: kicker.gamesRepresented || 0,
      latestEligibleGame: kicker.latestEligibleGame || null,
      blockedAttemptTreatment: kicker.blockedAttemptTreatment || null,
      leagueRates: kicker.leagueRates || null,
      provenance: kicker.provenance || null,
    },
  };
  for (const field of ["expectedPoints", "expectedPossessions"]) {
    if (!Number.isFinite(result[field])) throw new Error(`Non-finite score simulation.${field}`);
  }
  for (const field of ["expectedFieldGoalAttempts", "expectedFieldGoals", "expectedExtraPoints",
    "fieldGoalAttemptRate", "expectedFieldGoalMakeRate", "extraPointMakeRate",
    "fieldGoalWeatherMultiplier", "extraPointWeatherMultiplier"]) {
    if (!Number.isFinite(result.specialTeamsSimulation[field])) {
      throw new Error(`Non-finite special-teams simulation.${field}`);
    }
  }
  assertFiniteSimulation(result.specialTeamsSimulation, "special-teams simulation");
  // Kept off the saved prediction: lets the game pick a different shown score from the
  // same simulations when the first choice would lead the other way to the win chance.
  Object.defineProperty(result, "reselectRepresentative", {
    value: (bounds) => selectRepresentativeSimulation(simulations, calibratedPoints, bounds),
    enumerable: false,
  });
  return result;
}

// The shown score must lead the same way as the win chance. When the representative
// games disagree (near-even matchups), re-pick one team's shown score from its own
// simulations so the favourite leads, changing whichever score moves least from its
// expected points. Win chances and expected points are untouched.
export function alignShownScore(away, home, favourite) {
  const homeLeads = favourite === "home";
  const options = [];
  const homePick = home.reselectRepresentative?.(
    homeLeads ? { above: away.score } : { below: away.score });
  if (homePick) {
    options.push({ away, home: { ...home, ...homePick },
      cost: Math.abs(homePick.score - home.expectedPoints) });
  }
  const awayPick = away.reselectRepresentative?.(
    homeLeads ? { below: home.score } : { above: home.score });
  if (awayPick) {
    options.push({ away: { ...away, ...awayPick }, home,
      cost: Math.abs(awayPick.score - away.expectedPoints) });
  }
  if (!options.length) return { away, home };
  const best = options.reduce((pick, option) => option.cost < pick.cost ? option : pick);
  return { away: best.away, home: best.home };
}

function normalizedKickShares(priors) {
  const shares = Object.fromEntries(Object.entries(priors || {})
    .map(([bucket, value]) => [bucket, Math.max(0, num(value.attemptShare, 0))]));
  const total = Object.values(shares).reduce((sum, value) => sum + value, 0);
  if (total > 0) return Object.fromEntries(Object.entries(shares)
    .map(([bucket, share]) => [bucket, share / total]));
  return { under30: 0.18, from30to39: 0.29, from40to49: 0.31, from50plus: 0.22 };
}

function simulateScoringOutcomes({
  count,
  seed,
  expectedPossessions,
  touchdownDriveRate,
  fieldGoalAttemptRate,
  passingTouchdownShare,
  fieldGoalRatesByBucket,
  fieldGoalDistanceShares,
  extraPointMakeRate,
  defensiveTouchdownRate,
}) {
  const random = createSeededRandom(seed);
  const outcomes = [];

  // Every simulated game uses the same random draws in the same places, whatever happens on each
  // drive: one for possessions, two for a defensive score, and three per drive slot. A small change
  // in a rate then only changes the drives it should; with a variable number of draws, one flipped
  // drive reshuffled every later draw and the average moved in jagged steps (up to 0.08 points
  // the wrong way for a 0.01-point change).
  for (let simulation = 0; simulation < count; simulation += 1) {
    const possessions = stochasticRound(expectedPossessions, random);
    let passingTD = 0;
    let rushingTD = 0;
    let defensiveTD = random() < defensiveTouchdownRate ? 1 : 0;
    const defensiveExtraPointDraw = random();
    let fieldGoalAttempts = 0;
    let fieldGoals = 0;
    let offensiveExtraPoints = 0;
    const attemptBuckets = [];

    for (let drive = 0; drive < MAX_SIMULATED_DRIVES; drive += 1) {
      const outcome = random();
      const detail = random();
      const extraPointDraw = random();
      if (drive >= possessions) continue;

      if (outcome < touchdownDriveRate) {
        if (detail < passingTouchdownShare) passingTD += 1;
        else rushingTD += 1;
        if (extraPointDraw < extraPointMakeRate) offensiveExtraPoints += 1;
        continue;
      }

      if (outcome < touchdownDriveRate + fieldGoalAttemptRate) {
        fieldGoalAttempts += 1;
        const distanceDraw = (outcome - touchdownDriveRate) / fieldGoalAttemptRate;
        const bucket = chooseKickBucket(fieldGoalDistanceShares, distanceDraw);
        attemptBuckets.push(bucket);
        if (detail < fieldGoalRatesByBucket[bucket]) fieldGoals += 1;
      }
    }

    // Defensive scores are deliberately limited to one representative event.
    defensiveTD = Math.min(defensiveTD, 1);
    fieldGoals = Math.min(fieldGoals, 4);
    fieldGoalAttempts = Math.max(fieldGoals, Math.min(fieldGoalAttempts, 5));
    const fieldGoalAttemptsByBucket = Object.fromEntries(
      Object.keys(fieldGoalDistanceShares).map((bucket) => [
        bucket,
        attemptBuckets.slice(0, fieldGoalAttempts).filter((attempt) => attempt === bucket).length,
      ])
    );

    const touchdowns = passingTD + rushingTD + defensiveTD;
    const extraPoints = offensiveExtraPoints
      + (defensiveTD && defensiveExtraPointDraw < extraPointMakeRate ? 1 : 0);

    const twoPoint = 0;
    const safeties = 0;
    const score =
      touchdowns * 6 +
      fieldGoals * 3 +
      extraPoints +
      twoPoint * 2 +
      safeties * 2;

    outcomes.push({
      score,
      passingTD,
      rushingTD,
      defensiveTD,
      fieldGoals,
      fieldGoalAttempts,
      extraPoints,
      fieldGoalAttemptsByBucket,
      twoPoint,
      safeties,
    });
  }

  return outcomes;
}

function chooseKickBucket(shares, value) {
  let remaining = value;
  for (const [bucket, share] of Object.entries(shares)) {
    remaining -= share;
    if (remaining < 0) return bucket;
  }
  return Object.keys(shares).at(-1) || "from40to49";
}

function selectRepresentativeSimulation(simulations, targetPoints, bounds = null) {
  const averages = averageSimulationEvents(simulations);
  const candidates = bounds
    ? simulations.filter((candidate) =>
      (bounds.above == null || candidate.score > bounds.above) &&
      (bounds.below == null || candidate.score < bounds.below))
    : simulations;
  if (!candidates.length) return null;
  let best = candidates[0];
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    const distance =
      Math.abs(candidate.score - targetPoints) * 2.5 +
      Math.abs(candidate.passingTD - averages.passingTD) * 1.2 +
      Math.abs(candidate.rushingTD - averages.rushingTD) * 1.15 +
      Math.abs(candidate.defensiveTD - averages.defensiveTD) * 1.8 +
      Math.abs(candidate.fieldGoals - averages.fieldGoals) * 1.1 +
      Math.abs(candidate.extraPoints - averages.extraPoints) * 0.4;

    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }

  return best;
}

function averageSimulationEvents(simulations) {
  const totals = simulations.reduce(
    (result, simulation) => ({
      passingTD: result.passingTD + simulation.passingTD,
      rushingTD: result.rushingTD + simulation.rushingTD,
      defensiveTD: result.defensiveTD + simulation.defensiveTD,
      fieldGoals: result.fieldGoals + simulation.fieldGoals,
      extraPoints: result.extraPoints + simulation.extraPoints,
    }),
    { passingTD: 0, rushingTD: 0, defensiveTD: 0, fieldGoals: 0, extraPoints: 0 }
  );

  const divisor = Math.max(1, simulations.length);
  return Object.fromEntries(
    Object.entries(totals).map(([key, value]) => [key, value / divisor])
  );
}

function stochasticRound(value, random) {
  const lower = Math.floor(value);
  return lower + (random() < value - lower ? 1 : 0);
}

function createSeededRandom(seedValue) {
  let seed = 2166136261;
  const text = String(seedValue || "fourth-down");

  for (let index = 0; index < text.length; index += 1) {
    seed ^= text.charCodeAt(index);
    seed = Math.imul(seed, 16777619);
  }

  return function random() {
    seed += 0x6d2b79f5;
    let value = seed;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function calculateWinProbability(projectedMargin, modelLayers, market) {
  const layers = Object.entries(modelLayers || {})
    .filter(([name, layer]) => !CORRELATED_MATCHUP_LAYERS.includes(name) && !SITUATIONAL_MATCHUP_LAYERS.includes(name) &&
      layer && typeof layer === "object" && "confidence" in layer)
    .map(([, layer]) => layer);
  const available = layers.filter((layer) => layer.available !== false && Number(layer.confidence) > 0);
  const active = available.filter((layer) => layer.active);
  const meanConfidence = available.length
    ? available.reduce((sum, layer) => sum + Number(layer.confidence || 0), 0) / available.length
    : 0.35;
  const coverage = Math.min(1, available.length / 12);
  const dataQuality = clamp(meanConfidence * 0.6 + coverage * 0.4, 0.25, 0.9);
  const marketReliability = market?.active ? clamp(Number(market.reliability || 0), 0, 1) : 0;
  const effectiveMargin = projectedMargin * (0.78 + dataQuality * 0.22);
  const rawHome = 1 / (1 + Math.exp(-effectiveMargin / 6.5));
  const home = clamp(0.5 + (rawHome - 0.5) * (0.72 + dataQuality * 0.28), 0.08, 0.92);
  const reasons = [
    `${active.length} active model layers`,
    `${Math.round(dataQuality * 100)}% data-quality score`,
  ];
  if (marketReliability > 0) reasons.push(`${Math.round(marketReliability * 100)}% market reliability`);
  if (Math.abs(projectedMargin) <= 3) reasons.push("Projected margin is three points or fewer");
  return {
    home: round3(home),
    away: round3(1 - home),
    dataQuality: round3(dataQuality),
    reasons,
  };
}

function confidenceLabel(margin) {
  if (margin <= 3) return "Coin flip";
  if (margin <= 7) return "Slight lean";
  if (margin <= 14) return "Favoured";
  return "Strong edge";
}

function normalizeTeamCode(code) {
  const normalized = String(code || "").trim().toUpperCase();
  const aliases = { WAS: "WSH", LA: "LAR", OAK: "LV", SD: "LAC", STL: "LAR" };
  return aliases[normalized] || normalized;
}

function formatSigned(value) {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded >= 0 ? "+" : ""}${rounded.toFixed(1)}`;
}

function expClamp(logEffect, min, max) { return clamp(Math.exp(logEffect), min, max); }
function num(value, fallback) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function nullableNum(value) { const n = Number(value); return value == null || !Number.isFinite(n) ? null : n; }
function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
function clampInt(value, min, max) { return Math.min(max, Math.max(min, Math.round(value))); }
function round3(value) { return Math.round(value * 1000) / 1000; }
