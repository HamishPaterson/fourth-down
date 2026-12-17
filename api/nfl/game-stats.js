import { createClient } from "@supabase/supabase-js";
import NFLVERSE_PLAYER_METRICS from "../../data/nflverse-player-metrics.js";
import { playerMetricsResponse } from "../../api-lib/playerMetrics.js";
import { buildWinningTeamSplits } from "../../api-lib/winningTeamSplits.js";
import { loadTrackRecord } from "../../api-lib/trackRecord.js";
import { createHash } from "node:crypto";
import { providerCache, keepAlive, MINUTE } from "../../api-lib/serverCache.js";
import { readWeekRows, readWithRetry } from "../../api-lib/weekPredictionRows.js";
import { completePrediction, retainPrediction } from "../../api-lib/predictionEligibility.js";

const STATS_URL =
  "https://api.balldontlie.io/nfl/v1/stats";

const GAMES_URL =
  "https://api.balldontlie.io/nfl/v1/games";

// Our BALLDONTLIE plan does not include the box-score stats endpoint (HTTP 401). Until it
// does, team form is built from real final scores in the season schedule, which the plan
// does include: the scoring baseline (points scored and allowed, recency-weighted and
// regressed) is the model's own starting point instead of the bookmaker's totals. The
// box-score layers this route used to add are covered by the NFLverse play-by-play layers.
export const TEAM_FORM_STATS_AVAILABLE = false;

const LEAGUE_PRIOR = 22;
const PRIOR_GAMES = 4;

const RECENCY_WEIGHTS = [0.75, 0.85, 0.95, 1];

const TEAM_ALIASES = {
  WAS: "WSH",
  LA: "LAR",
  OAK: "LV",
  SD: "LAC",
  STL: "LAR",
};

import { isTrustedJob, withApprovedUser } from "../../api-lib/authorization.js";
import { isFinalGame, isValidCompletedResult as isCompletedResult, getGameTeamCode as getResultTeamCode, getGameScore as getResultScore } from "../../src/services/gameResults.js";

export default withApprovedUser(handler);
export async function handler(req, res) {
  if (String(req.query?.action || "").toLowerCase() === "refresh-predictions") {
    const { createPredictionRefreshHandler } = await import("../../api-lib/predictionRefresh.js");
    return createPredictionRefreshHandler()(req, res);
  }
  if (String(req.query?.action || "").toLowerCase() === "player-metrics") {
    return handlePlayerMetrics(req, res);
  }
  if (String(req.query?.action || "").toLowerCase() === "track-record") {
    return handleTrackRecord(req, res);
  }
  if (String(req.query?.action || "").toLowerCase() === "weekly-backup") {
    return handleWeeklyBackup(req, res);
  }
  if (String(req.query?.action || "").toLowerCase() === "lock-day-refresh") {
    return handleLockDayRefresh(req, res);
  }
  if (String(req.query?.action || "").toLowerCase() === "late-news-refresh") {
    return handleLateNewsRefresh(req, res);
  }
  if (String(req.query?.action || "").toLowerCase() === "send-alert") {
    return handleSendAlert(req, res);
  }
  if (String(req.query?.action || "").toLowerCase() === "winning-splits") {
    return handleWinningSplits(req, res);
  }
  if (String(req.query?.action || "").toLowerCase() === "predictions") {
    return handlePredictionLedger(req, res);
  }
  if (String(req.query?.action || "").toLowerCase() === "weather") {
    const { handleGameWeather } = await import("../../api-lib/gameWeather.js");
    return handleGameWeather(req, res);
  }

  if (req.method !== "GET") {
    return res.status(405).json({
      error: "Method not allowed",
    });
  }

  const apiKey =
    process.env.BALLDONTLIE_API_KEY;

  if (!apiKey) {
    return res.status(500).json({
      error:
        "BALLDONTLIE_API_KEY is not configured",
    });
  }

  try {
    const gameId = Number(req.query.id);

    if (
      Number.isInteger(gameId) &&
      gameId > 0
    ) {
      const records = await fetchStats(
        apiKey,
        [gameId]
      );

      return res.status(200).json({
        gameId,
        recordCount: records.length,
        teams: aggregateTeamStats(records),
        refreshedAt:
          new Date().toISOString(),
      });
    }

    const away = normalizeTeamCode(
      req.query.away
    );

    const home = normalizeTeamCode(
      req.query.home
    );

    const season = Number(
      req.query.season
    );

    const week = Number(
      req.query.week
    );

    if (
      !away ||
      !home ||
      !Number.isInteger(season) ||
      !Number.isInteger(week)
    ) {
      return res.status(400).json({
        error:
          "Provide either a valid game id or season, week, away and home",
      });
    }

    // Without box-score stats only server predictions, which pass the schedule they already
    // hold, build scoring form; a browser request would refetch the whole schedule.
    if (week <= 1 || (!TEAM_FORM_STATS_AVAILABLE && !req.predictionSeasonGames)) {
      return sendNeutralResponse(
        res,
        season,
        week,
        away,
        home
      );
    }

    const seasonGames =
      req.predictionSeasonGames || await fetchSeasonGames(
        apiKey,
        season
      );

    const completedGames =
      seasonGames.filter(
        (game) =>
          isCompletedGame(game) &&
          Number(game.week) < week &&
          game.postseason !== true
      );

    const awayGames = getTeamGames(
      completedGames,
      away
    );

    const homeGames = getTeamGames(
      completedGames,
      home
    );

    if (
      !awayGames.length ||
      !homeGames.length
    ) {
      return sendNeutralResponse(
        res,
        season,
        week,
        away,
        home
      );
    }

    if (!TEAM_FORM_STATS_AVAILABLE) {
      const leagueAverage = getDynamicLeagueAverage(completedGames);
      return res.status(200).json({
        season,
        week,
        leagueAverage,
        away: { ...createNeutralForm(away), games: awayGames.length },
        home: { ...createNeutralForm(home), games: homeGames.length },
        modelLayers: {
          ...createNeutralLayers(),
          scoringBaseline: buildScoringBaseline(away, home, awayGames, homeGames, completedGames, leagueAverage),
        },
        sampleGames: awayGames.length + homeGames.length,
        source: "final scores from the season schedule",
        refreshedAt: new Date().toISOString(),
      });
    }

    const recentGames =
      getUniqueGames([
        ...awayGames.slice(-4),
        ...homeGames.slice(-4),
      ]);

    const records = await fetchStats(
      apiKey,
      recentGames.map(
        (game) => game.id
      )
    );

    const recordsByGame =
      groupRecordsByGame(records);

    const awayForm = buildTeamForm(
      away,
      awayGames.slice(-4),
      recordsByGame
    );

    const homeForm = buildTeamForm(
      home,
      homeGames.slice(-4),
      recordsByGame
    );

    const leagueAverage =
      getDynamicLeagueAverage(
        completedGames
      );

    const scoringBaseline =
      buildScoringBaseline(
        away,
        home,
        awayGames,
        homeGames,
        completedGames,
        leagueAverage
      );

    res.setHeader(
      "Cache-Control",
      "public, s-maxage=900, stale-while-revalidate=3600"
    );

    return res.status(200).json({
      season,
      week,
      leagueAverage,
      away: awayForm,
      home: homeForm,

      modelLayers: {
        scoringBaseline,

        ...compareForms(
          awayForm,
          homeForm
        ),
      },

      sampleGames:
        recentGames.length,

      refreshedAt:
        new Date().toISOString(),
    });
  } catch (error) {
    const requestedGameId = Number(req.query.id);
    if (Number.isInteger(requestedGameId) && requestedGameId > 0) {
      return res.status(200).json({
        gameId: requestedGameId,
        recordCount: 0,
        teams: {},
        available: false,
        message: "Live player statistics are not available from the current data plan.",
        refreshedAt: new Date().toISOString(),
      });
    }

    const fallbackAway = normalizeTeamCode(req.query.away);
    const fallbackHome = normalizeTeamCode(req.query.home);
    const fallbackSeason = Number(req.query.season);
    const fallbackWeek = Number(req.query.week);
    if (fallbackAway && fallbackHome && Number.isInteger(fallbackSeason) && Number.isInteger(fallbackWeek)) {
      res.setHeader("X-Fourth-Down-Data-Status", "neutral-fallback");
      return sendNeutralResponse(res, fallbackSeason, fallbackWeek, fallbackAway, fallbackHome);
    }
    return res.status(Number(error?.status) || 500).json({
      error: error instanceof Error ? error.message : String(error),
      details: "NFL statistics request failed",
    });
  }
}

function handlePlayerMetrics(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const season = Number(req.query.season || NFLVERSE_PLAYER_METRICS.season);
  const requestedWeek = Number(req.query.week);
  const away = normalizeTeamCode(req.query.away);
  const home = normalizeTeamCode(req.query.home);
  if (!away || !home || !Number.isInteger(season) || !Number.isInteger(requestedWeek) || requestedWeek < 1 || requestedWeek > 18) {
    return res.status(400).json({ error: "Provide season, week, away and home" });
  }
  res.setHeader("Cache-Control", "public, s-maxage=900, stale-while-revalidate=3600");
  return res.status(200).json(playerMetricsResponse(NFLVERSE_PLAYER_METRICS, {
    season, week: requestedWeek, away, home,
  }));
}

// Record against .500-or-better teams, for the matchup breakdown. Display only. The season's
// games are shared across requests for half an hour so page views don't use up the
// schedule provider's allowance.
async function handleWinningSplits(req, res, { loadGames = loadSeasonGames } = {}) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const season = Number(req.query.season || 2026);
  const week = Number(req.query.week);
  const away = normalizeTeamCode(req.query.away);
  const home = normalizeTeamCode(req.query.home);
  if (!away || !home || !Number.isInteger(season) || !Number.isInteger(week) || week < 1 || week > 18) {
    return res.status(400).json({ error: "Provide season, week, away and home" });
  }
  const apiKey = process.env.BALLDONTLIE_API_KEY;
  if (!apiKey) return res.status(500).json({ error: "BALLDONTLIE_API_KEY is not configured" });
  try {
    const games = week > 1 ? await loadGames(apiKey, season) : [];
    return res.status(200).json({ season, ...buildWinningTeamSplits(games, { week, teams: [away, home] }) });
  } catch (error) {
    return res.status(502).json({ error: "Season results are unavailable right now" });
  }
}
export { handleWinningSplits };

// Push alerts, for scheduled jobs only (off until VAPID keys are set; see api-lib/pushAlerts.js).
// kind=picks-ready after the weekly job; kind=multi-locked runs daily and sends once the week's Multi has locked;
// kind=lock-picks is sent by the owner and skips users who have already locked a pick this week.
async function handleSendAlert(req, res, { createClient = createServerClient, now = () => new Date() } = {}) {
  res.setHeader("Cache-Control", "no-store");
  if (!isTrustedJob(req.headers?.authorization)) return res.status(401).json({ error: "Unauthorized" });
  const kind = String(req.query.kind || "");
  const { getCalendarWeek } = await import("../../src/services/weekLifecycle.js");
  const { sendAlert, pushAlertsConfig } = await import("../../api-lib/pushAlerts.js");
  if (!pushAlertsConfig()) return res.status(200).json({ status: "disabled", sent: 0 });
  const season = 2026, week = Number(req.query.week) || getCalendarWeek(now());
  try {
    const client = createClient();
    if (kind === "multi-locked") {
      const { data, error } = await client.from("weekly_best_multis").select("locked_at,legs").eq("season", season).eq("week", week);
      if (error) throw new Error("Multi state unavailable");
      if (!(data || []).some((row) => row.locked_at && row.legs?.length)) return res.status(200).json({ status: "not locked", sent: 0 });
    }
    let skipUsers = new Set();
    if (kind === "lock-picks") {
      const { data, error } = await client.from("fan_picks").select("user_id").eq("season", season).eq("week", week).not("locked_at", "is", null);
      if (error) throw new Error("Locked picks unavailable");
      skipUsers = new Set((data || []).map((row) => row.user_id));
    }
    return res.status(200).json(await sendAlert(client, kind, { season, week, skipUsers }));
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : "Alert not sent" });
  }
}
export { handleSendAlert };

// Daily Vercel cron: starts the weekly GitHub job if GitHub skipped it (see api-lib/weeklyRunBackup.js).
async function handleWeeklyBackup(req, res, { run } = {}) {
  res.setHeader("Cache-Control", "no-store");
  if (!isTrustedJob(req.headers?.authorization)) return res.status(401).json({ error: "Unauthorized" });
  try {
    const runBackup = run || (await import("../../api-lib/weeklyRunBackup.js")).runWeeklyBackup;
    return res.status(200).json(await runBackup());
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : "Backup check failed" });
  }
}
export { handleWeeklyBackup };

// Thursday-morning prediction refresh before the Multi locks (api-lib/lockDayRefresh.js).
async function handleLockDayRefresh(req, res, { run } = {}) {
  res.setHeader("Cache-Control", "no-store");
  if (!isTrustedJob(req.headers?.authorization)) return res.status(401).json({ error: "Unauthorized" });
  try {
    let runRefresh = run;
    if (!runRefresh) {
      const [{ runLockDayRefresh }, { createPredictionRefreshHandler }] = await Promise.all([
        import("../../api-lib/lockDayRefresh.js"), import("../../api-lib/predictionRefresh.js")]);
      runRefresh = () => runLockDayRefresh({ refresh: createPredictionRefreshHandler() });
    }
    const result = await runRefresh();
    if (result.status === "failed") console.error("Lock-day refresh failed:", result.reason);
    return res.status(result.status === "failed" ? 502 : 200).json(result);
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : "Lock-day refresh failed" });
  }
}
export { handleLockDayRefresh };

// Weekend late team news, kept beside each saved pick (api-lib/lateNewsRefresh.js).
async function handleLateNewsRefresh(req, res, { run } = {}) {
  res.setHeader("Cache-Control", "no-store");
  if (!isTrustedJob(req.headers?.authorization)) return res.status(401).json({ error: "Unauthorized" });
  try {
    let runRefresh = run;
    if (!runRefresh) {
      const [{ runLateNewsRefresh }, { createPredictionRefreshHandler }] = await Promise.all([
        import("../../api-lib/lateNewsRefresh.js"), import("../../api-lib/predictionRefresh.js")]);
      runRefresh = () => runLateNewsRefresh({ refresh: createPredictionRefreshHandler() });
    }
    const result = await runRefresh();
    if (result.status === "failed") console.error("Late team news failed:", result.reason);
    return res.status(result.status === "failed" ? 502 : 200).json(result);
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error ? error.message : "Late team news failed" });
  }
}
export { handleLateNewsRefresh };

// Every Best Bet and Weekly Multi graded at the saved price, for the Results page. Read only.
async function handleTrackRecord(req, res, { createClient = createServerClient, load = loadTrackRecord } = {}) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const season = Number(req.query.season || 2026);
  if (!Number.isInteger(season) || season < 2002) return res.status(400).json({ error: "Invalid season" });
  try {
    const record = await providerCache(`track-record:${season}`, 10 * MINUTE, () => load(createClient(), season));
    return res.status(200).json({ ...record, refreshedAt: new Date().toISOString() });
  } catch {
    return res.status(502).json({ error: "The betting record is unavailable right now" });
  }
}
export { handleTrackRecord };

function loadSeasonGames(apiKey, season) {
  return providerCache(`season-games:${season}`, 30 * MINUTE, () => fetchSeasonGames(apiKey, season));
}

function sendNeutralResponse(
  res,
  season,
  week,
  away,
  home
) {
  res.setHeader(
    "Cache-Control",
    "public, s-maxage=900, stale-while-revalidate=3600"
  );

  return res.status(200).json({
    season,
    week,
    leagueAverage:
      LEAGUE_PRIOR,

    away:
      createNeutralForm(away),

    home:
      createNeutralForm(home),

    modelLayers:
      createNeutralLayers(),

    sampleGames: 0,

    refreshedAt:
      new Date().toISOString(),
  });
}

async function fetchSeasonGames(
  apiKey,
  season
) {
  const games = [];
  let cursor = null;

  do {
    const params =
      new URLSearchParams();

    params.append(
      "seasons[]",
      String(season)
    );

    params.set(
      "per_page",
      "100"
    );

    if (cursor !== null) {
      params.set(
        "cursor",
        String(cursor)
      );
    }

    const body = await getJson(
      `${GAMES_URL}?${params.toString()}`,
      apiKey
    );

    games.push(
      ...(body.data || [])
    );

    cursor =
      body.meta?.next_cursor ??
      null;
  } while (cursor !== null);

  return games;
}

async function fetchStats(
  apiKey,
  gameIds
) {
  if (!gameIds.length) {
    return [];
  }

  const records = [];
  let cursor = null;

  do {
    const params =
      new URLSearchParams();

    for (const gameId of gameIds) {
      params.append(
        "game_ids[]",
        String(gameId)
      );
    }

    params.set(
      "per_page",
      "100"
    );

    if (cursor !== null) {
      params.set(
        "cursor",
        String(cursor)
      );
    }

    const body = await getJson(
      `${STATS_URL}?${params.toString()}`,
      apiKey
    );

    records.push(
      ...(body.data || [])
    );

    cursor =
      body.meta?.next_cursor ??
      null;
  } while (cursor !== null);

  return records;
}

async function getJson(
  url,
  apiKey
) {
  const response = await fetch(
    url,
    {
      headers: {
        Authorization: apiKey,
        Accept: "application/json",
      },
    }
  );

  const responseText =
    await response.text();

  let body;

  try {
    body = responseText
      ? JSON.parse(responseText)
      : {};
  } catch {
    body = {
      error:
        responseText ||
        "Invalid upstream response",
    };
  }

  if (!response.ok) {
    const message =
      typeof body.error === "string"
        ? body.error
        : `BALLDONTLIE returned HTTP ${response.status}`;

    const error =
      new Error(message);

    error.status =
      response.status;

    throw error;
  }

  return body;
}

export function buildScoringBaseline(
  away,
  home,
  awayGames,
  homeGames,
  leagueGames,
  leagueAverage
) {
  const leagueScores =
    leagueGames.flatMap(
      (game) => [
        getGameScore(
          game,
          "away"
        ),

        getGameScore(
          game,
          "home"
        ),
      ]
    );

  const lowerBoundary =
    calculatePercentile(
      leagueScores,
      0.1,
      7
    );

  const upperBoundary =
    calculatePercentile(
      leagueScores,
      0.9,
      38
    );

  const awayOffensiveAverage =
    regressAverage(
      calculateWeightedAverage(
        awayGames,
        away,
        true,
        lowerBoundary,
        upperBoundary
      ),
      awayGames.length,
      leagueAverage
    );

  const homeOffensiveAverage =
    regressAverage(
      calculateWeightedAverage(
        homeGames,
        home,
        true,
        lowerBoundary,
        upperBoundary
      ),
      homeGames.length,
      leagueAverage
    );

  const awayDefensiveAverage =
    regressAverage(
      calculateWeightedAverage(
        awayGames,
        away,
        false,
        lowerBoundary,
        upperBoundary
      ),
      awayGames.length,
      leagueAverage
    );

  const homeDefensiveAverage =
    regressAverage(
      calculateWeightedAverage(
        homeGames,
        home,
        false,
        lowerBoundary,
        upperBoundary
      ),
      homeGames.length,
      leagueAverage
    );

  const awayMatchupBaseline =
    awayOffensiveAverage *
      0.55 +
    homeDefensiveAverage *
      0.45;

  const homeMatchupBaseline =
    homeOffensiveAverage *
      0.55 +
    awayDefensiveAverage *
      0.45;

  const minimumSample =
    Math.min(
      awayGames.length,
      homeGames.length
    );

  return {
    active: true,

    awayPoints: 0,
    homePoints: 0,

    awayExpected:
      roundThree(
        awayMatchupBaseline
      ),

    homeExpected:
      roundThree(
        homeMatchupBaseline
      ),

    leagueAverage:
      roundThree(
        leagueAverage
      ),

    gamesUsed: {
      away: awayGames.length,
      home: homeGames.length,
    },

    confidence: clamp(
      minimumSample / 8,
      0.2,
      0.8
    ),

    reasons: [
      "Winsorised, recency-weighted current-season scoring against opponent points allowed",
    ],
  };
}

function getDynamicLeagueAverage(
  games
) {
  const scores =
    games.flatMap(
      (game) => [
        getGameScore(
          game,
          "away"
        ),

        getGameScore(
          game,
          "home"
        ),
      ]
    );

  const rawLeagueAverage =
    scores.length > 0
      ? scores.reduce(
          (
            total,
            score
          ) =>
            total + score,
          0
        ) /
        scores.length
      : LEAGUE_PRIOR;

  const currentSeasonWeight =
    Math.min(
      games.length / 32,
      1
    );

  return roundThree(
    LEAGUE_PRIOR *
      (
        1 -
        currentSeasonWeight
      ) +
      rawLeagueAverage *
        currentSeasonWeight
  );
}

export function calculateWeightedAverage(
  games,
  team,
  usePointsScored,
  lowerBoundary,
  upperBoundary
) {
  if (!games.length) return LEAGUE_PRIOR;
  const scores =
    games.map((game) => {
      const isHome =
        getGameTeamCode(
          game,
          "home"
        ) === team;

      const side = usePointsScored === isHome ? "home" : "away";
      const value = side === "home"
        ? game.home_team_score ?? game.home_score
        : game.visitor_team_score ?? game.away_team_score ?? game.away_score;
      if (
        !["number", "string"].includes(typeof value) ||
        String(value).trim() === "" ||
        !Number.isFinite(Number(value))
      ) {
        throw new Error(`Invalid ${side} score in scoring baseline for game ${game.id}`);
      }

      return clamp(
        Number(value),
        lowerBoundary,
        upperBoundary
      );
    });

  // Keep the existing last-four weights; older games retain the oldest weight.
  const weights = scores.map((_, index) =>
    RECENCY_WEIGHTS[Math.max(0, RECENCY_WEIGHTS.length - scores.length + index)]
  );

  const weightedTotal =
    scores.reduce(
      (
        total,
        score,
        index
      ) =>
        total +
        score *
          weights[index],
      0
    );

  const totalWeight =
    weights.reduce(
      (
        total,
        weight
      ) =>
        total + weight,
      0
    );

  return (
    weightedTotal /
    totalWeight
  );
}

function regressAverage(
  robustAverage,
  gamesPlayed,
  leagueAverage
) {
  const teamWeight =
    gamesPlayed /
    (
      gamesPlayed +
      PRIOR_GAMES
    );

  return (
    robustAverage *
      teamWeight +
    leagueAverage *
      (
        1 -
        teamWeight
      )
  );
}

function calculatePercentile(
  values,
  fraction,
  fallback
) {
  const sorted =
    values
      .filter(
        Number.isFinite
      )
      .sort(
        (first, second) =>
          first - second
      );

  if (!sorted.length) {
    return fallback;
  }

  const position =
    (
      sorted.length -
      1
    ) *
    fraction;

  const lowerIndex =
    Math.floor(position);

  const upperIndex =
    Math.ceil(position);

  if (
    lowerIndex === upperIndex
  ) {
    return sorted[
      lowerIndex
    ];
  }

  return (
    sorted[lowerIndex] +
    (
      sorted[upperIndex] -
      sorted[lowerIndex]
    ) *
      (
        position -
        lowerIndex
      )
  );
}

function buildTeamForm(
  team,
  games,
  recordsByGame
) {
  if (!games.length) {
    return createNeutralForm(
      team
    );
  }

  const totals =
    createEmptyTotals();

  for (const game of games) {
    const records =
      recordsByGame.get(
        String(game.id)
      ) || [];

    const teamStats =
      aggregateTeamStats(
        records
      )[team] ||
      createEmptyTotals();

    addTotals(
      totals,
      teamStats
    );

    const isHome =
      getGameTeamCode(
        game,
        "home"
      ) === team;

    totals.pointsFor +=
      getGameScore(
        game,
        isHome
          ? "home"
          : "away"
      );

    totals.pointsAgainst +=
      getGameScore(
        game,
        isHome
          ? "away"
          : "home"
      );
  }

  const gameCount =
    games.length;

  const offensivePlays =
    totals.passingAttempts +
    totals.rushingAttempts;

  return {
    team,
    games: gameCount,

    pointsForPerGame:
      roundThree(
        totals.pointsFor /
          gameCount
      ),

    pointsAgainstPerGame:
      roundThree(
        totals.pointsAgainst /
          gameCount
      ),

    offensivePlaysPerGame:
      roundThree(
        offensivePlays /
          gameCount
      ),

    yardsPerPlay:
      roundThree(
        (
          totals.passingYards +
          totals.rushingYards
        ) /
        Math.max(
          1,
          offensivePlays
        )
      ),

    interceptionRate:
      roundThree(
        totals.interceptionsThrown /
        Math.max(
          1,
          totals.passingAttempts
        )
      ),

    sackRateAllowed:
      roundThree(
        totals.sacksAllowed /
        Math.max(
          1,
          totals.passingAttempts +
            totals.sacksAllowed
        )
      ),

    defensiveSacksPerGame:
      roundThree(
        totals.sacks /
          gameCount
      ),

    fumbleRecoveryRate:
      roundThree(
        totals.fumblesRecovered /
        Math.max(
          1,
          totals.fumblesForced +
            totals.fumbles
        )
      ),

    turnoverMarginPerGame:
      roundThree(
        (
          totals.defensiveInterceptions +
          totals.fumblesRecovered -
          totals.interceptionsThrown -
          totals.fumblesLost
        ) /
        gameCount
      ),

    completionRate: roundThree(totals.passingCompletions / Math.max(1, totals.passingAttempts)),
    passingYardsPerAttempt: roundThree(totals.passingYards / Math.max(1, totals.passingAttempts)),
    rushingYardsPerAttempt: roundThree(totals.rushingYards / Math.max(1, totals.rushingAttempts)),
    offensiveTouchdownsPerGame: roundThree((totals.passingTouchdowns + totals.rushingTouchdowns) / gameCount),
    explosivePlayProxyPerGame: roundThree((totals.longReception + totals.longRushing) / gameCount),
    dataCoverage: {
      trueEpa: false,
      successRate: false,
      driveData: false,
      pressureRate: false,
      boxScoreEfficiency: true,
    },
    raw: totals,
  };
}

export function compareForms(
  away,
  home
) {
  if (
    !away.games ||
    !home.games
  ) {
    return createNeutralLayers();
  }

  const turnoverEdge =
    clamp(
      calculateTurnoverRegression(
        home
      ) -
      calculateTurnoverRegression(
        away
      ),
      -1.3,
      1.3
    );

  // Convert the allowed rate back to sacks/game using its dropback denominator.
  const awayDropbacksPerGame = (away.raw.passingAttempts + away.raw.sacksAllowed) / away.games;
  const homeDropbacksPerGame = (home.raw.passingAttempts + home.raw.sacksAllowed) / home.games;
  const homePressure =
    clamp(
      (
        home.defensiveSacksPerGame +
        away.sackRateAllowed *
          awayDropbacksPerGame
      ) *
        0.12,
      -0.65,
      0.65
    );

  const awayPressure =
    clamp(
      (
        away.defensiveSacksPerGame +
        home.sackRateAllowed *
          homeDropbacksPerGame
      ) *
        0.12,
      -0.65,
      0.65
    );

  const pressureHomePoints =
    clamp(
      homePressure -
        awayPressure,
      -0.8,
      0.8
    );

  const awayEfficiency = (away.passingYardsPerAttempt - 6.7) * 0.45 + (away.rushingYardsPerAttempt - 4.2) * 0.35 + (away.completionRate - 0.64) * 4;
  const homeEfficiency = (home.passingYardsPerAttempt - 6.7) * 0.45 + (home.rushingYardsPerAttempt - 4.2) * 0.35 + (home.completionRate - 0.64) * 4;
  const efficiencyEdge = clamp(homeEfficiency - awayEfficiency, -1.2, 1.2);
  const awayFinishing = clamp((away.offensiveTouchdownsPerGame - 2.5) * 0.32, -0.8, 0.8);
  const homeFinishing = clamp((home.offensiveTouchdownsPerGame - 2.5) * 0.32, -0.8, 0.8);
  const awayExplosive = clamp((away.explosivePlayProxyPerGame - 2) * 0.08, -0.45, 0.45);
  const homeExplosive = clamp((home.explosivePlayProxyPerGame - 2) * 0.08, -0.45, 0.45);
  const awayDriveProxy = clamp((away.pointsForPerGame / Math.max(1, away.offensivePlaysPerGame) - 0.35) * 4, -0.7, 0.7);
  const homeDriveProxy = clamp((home.pointsForPerGame / Math.max(1, home.offensivePlaysPerGame) - 0.35) * 4, -0.7, 0.7);
  const awaySituationalProxy = clamp((away.offensiveTouchdownsPerGame - 2.5) * 0.18, -0.45, 0.45);
  const homeSituationalProxy = clamp((home.offensiveTouchdownsPerGame - 2.5) * 0.18, -0.45, 0.45);

  const averagePlayVolume =
    (
      away.offensivePlaysPerGame +
      home.offensivePlaysPerGame
    ) / 2;

  const paceTotal =
    clamp(
      (
        averagePlayVolume -
        63
      ) *
        0.06,
      -0.7,
      0.7
    );

  return {
    turnoverRegression:
      createLayer(
        -turnoverEdge / 2,
        turnoverEdge / 2,
        0.63,
        [
          "Interception and fumble-recovery regression",
        ]
      ),

    schemeMatchup:
      createLayer(
        -pressureHomePoints / 2,
        pressureHomePoints / 2,
        0.58,
        [
          "Pass protection versus defensive sack production",
        ]
      ),

    passProtection:
      createLayer(-pressureHomePoints / 2, pressureHomePoints / 2, 0.58, ["Sack rate allowed versus defensive sack production"]),

    driveEfficiency:
      createLayer(awayDriveProxy, homeDriveProxy, 0.34, ["Points-per-offensive-play proxy; true drive data are unavailable"]),

    situationalEfficiency:
      createLayer(awaySituationalProxy, homeSituationalProxy, 0.32, ["Touchdown finishing proxy; third-down splits are unavailable"]),

    earlyDownEpa:
      createLayer(-efficiencyEdge / 2, efficiencyEdge / 2, 0.46, ["Box-score efficiency proxy; true EPA is unavailable"]),

    explosivePlays:
      createLayer(awayExplosive, homeExplosive, 0.36, ["Long-rush and long-reception proxy"]),

    redZone:
      createLayer(awayFinishing, homeFinishing, 0.4, ["Touchdown finishing proxy; true red-zone trips are unavailable"]),

    pace:
      createLayer(
        paceTotal / 2,
        paceTotal / 2,
        0.52,
        [
          "Recent offensive play volume",
        ]
      ),
  };
}

function calculateTurnoverRegression(
  teamForm
) {
  const expectedInterceptionRate =
    0.023;

  const regressedInterceptionRate =
    (
      teamForm.raw
        .interceptionsThrown +
      expectedInterceptionRate *
        120
    ) /
    Math.max(
      1,
      teamForm.raw
        .passingAttempts +
        120
    );

  const fumbleRegression =
    (
      0.5 -
      teamForm.fumbleRecoveryRate
    ) *
    0.55;

  return clamp(
    (
      expectedInterceptionRate -
      regressedInterceptionRate
    ) *
      45 +
      fumbleRegression -
      teamForm.turnoverMarginPerGame *
        0.12,
    -1.3,
    1.3
  );
}

function aggregateTeamStats(
  records
) {
  const teams = {};

  for (const record of records) {
    const teamCode =
      normalizeTeamCode(
        record.team?.abbreviation
      );

    if (!teamCode) {
      continue;
    }

    if (!teams[teamCode]) {
      teams[teamCode] =
        createEmptyTotals();
    }

    const totals =
      teams[teamCode];

    totals.passingAttempts +=
      getRecordValue(
        record,
        "passing_attempts"
      );

    totals.passingYards +=
      getRecordValue(
        record,
        "passing_yards"
      );

    totals.passingCompletions += getRecordValue(record, "passing_completions");
    totals.passingTouchdowns += getRecordValue(record, "passing_touchdowns");

    totals.interceptionsThrown +=
      getRecordValue(
        record,
        "passing_interceptions"
      );

    totals.rushingAttempts +=
      getRecordValue(
        record,
        "rushing_attempts"
      );

    totals.rushingYards +=
      getRecordValue(
        record,
        "rushing_yards"
      );

    totals.rushingTouchdowns += getRecordValue(record, "rushing_touchdowns");
    totals.longRushing += getRecordValue(record, "long_rushing");
    totals.longReception += getRecordValue(record, "long_reception");

    totals.sacks +=
      getRecordValue(
        record,
        "sacks"
      );

    totals.sacksAllowed +=
      getRecordValue(
        record,
        "sacks_suffered"
      ) ||
      getRecordValue(
        record,
        "passing_sacks"
      );

    totals.defensiveInterceptions +=
      getRecordValue(
        record,
        "interceptions"
      ) ||
      getRecordValue(
        record,
        "defensive_interceptions"
      );

    totals.fumbles +=
      getRecordValue(
        record,
        "fumbles"
      );

    totals.fumblesLost +=
      getRecordValue(
        record,
        "fumbles_lost"
      );

    totals.fumblesForced +=
      getRecordValue(
        record,
        "fumbles_forced"
      );

    totals.fumblesRecovered +=
      getRecordValue(
        record,
        "fumbles_recovered"
      );
  }

  return teams;
}

function createNeutralLayers() {
  return {
    scoringBaseline:
      createLayer(
        0,
        0,
        0,
        []
      ),

    turnoverRegression:
      createLayer(
        0,
        0,
        0,
        []
      ),

    schemeMatchup:
      createLayer(
        0,
        0,
        0,
        []
      ),

    passProtection: createLayer(0, 0, 0, []),
    driveEfficiency: createLayer(0, 0, 0, []),
    situationalEfficiency: createLayer(0, 0, 0, []),

    earlyDownEpa:
      createLayer(
        0,
        0,
        0,
        []
      ),

    explosivePlays:
      createLayer(
        0,
        0,
        0,
        []
      ),

    redZone:
      createLayer(
        0,
        0,
        0,
        []
      ),

    pace:
      createLayer(
        0,
        0,
        0,
        []
      ),
  };
}

function createLayer(
  awayPoints,
  homePoints,
  confidence,
  reasons
) {
  return {
    active:
      Math.abs(awayPoints) >
        0.01 ||
      Math.abs(homePoints) >
        0.01,

    awayPoints:
      roundThree(
        awayPoints
      ),

    homePoints:
      roundThree(
        homePoints
      ),

    confidence,
    reasons,
  };
}

function createNeutralForm(team) {
  return {
    team,
    games: 0,
    pointsForPerGame: 0,
    pointsAgainstPerGame: 0,
    offensivePlaysPerGame: 0,
    yardsPerPlay: 0,
    interceptionRate: 0,
    sackRateAllowed: 0,
    defensiveSacksPerGame: 0,
    fumbleRecoveryRate: 0.5,
    turnoverMarginPerGame: 0,
    completionRate: 0.64,
    passingYardsPerAttempt: 6.7,
    rushingYardsPerAttempt: 4.2,
    offensiveTouchdownsPerGame: 2.5,
    explosivePlayProxyPerGame: 2,
    dataCoverage: { trueEpa: false, successRate: false, driveData: false, pressureRate: false, boxScoreEfficiency: false },
    raw: createEmptyTotals(),
  };
}

function createEmptyTotals() {
  return {
    passingAttempts: 0,
    passingCompletions: 0,
    passingYards: 0,
    passingTouchdowns: 0,
    interceptionsThrown: 0,
    rushingAttempts: 0,
    rushingYards: 0,
    rushingTouchdowns: 0,
    longRushing: 0,
    longReception: 0,
    sacks: 0,
    sacksAllowed: 0,
    defensiveInterceptions: 0,
    fumbles: 0,
    fumblesLost: 0,
    fumblesForced: 0,
    fumblesRecovered: 0,
    pointsFor: 0,
    pointsAgainst: 0,
  };
}

function getTeamGames(
  games,
  team
) {
  return games
    .filter(
      (game) =>
        gameIncludesTeam(
          game,
          team
        )
    )
    .sort(
      (first, second) =>
        new Date(first.date) -
        new Date(second.date)
    );
}

function groupRecordsByGame(
  records
) {
  const recordsByGame =
    new Map();

  for (const record of records) {
    const gameId = String(
      record.game?.id ||
      record.game_id ||
      ""
    );

    if (!gameId) {
      continue;
    }

    if (
      !recordsByGame.has(gameId)
    ) {
      recordsByGame.set(
        gameId,
        []
      );
    }

    recordsByGame
      .get(gameId)
      .push(record);
  }

  return recordsByGame;
}

function getUniqueGames(games) {
  return [
    ...new Map(
      games.map(
        (game) => [
          String(game.id),
          game,
        ]
      )
    ).values(),
  ];
}

function addTotals(
  target,
  source
) {
  for (
    const key of Object.keys(
      target
    )
  ) {
    target[key] +=
      toNumber(source[key]);
  }
}

function isCompletedGame(game) {
  const status = String(
    game.status ||
    game.status_state ||
    ""
  ).toLowerCase();

  return (
    status.includes("final") ||
    status.includes("complete") ||
    (
      game.home_team_score !==
        null &&
      game.home_team_score !==
        undefined &&
      (
        game.visitor_team_score !==
          null &&
        game.visitor_team_score !==
          undefined
      )
    )
  );
}

function gameIncludesTeam(
  game,
  team
) {
  return (
    getGameTeamCode(
      game,
      "home"
    ) === team ||
    getGameTeamCode(
      game,
      "away"
    ) === team
  );
}

function getGameTeamCode(
  game,
  side
) {
  const team =
    side === "away"
      ? game.visitor_team ||
        game.away_team
      : game.home_team;

  return normalizeTeamCode(
    team?.abbreviation ||
    game?.[
      `${side}_team_abbreviation`
    ]
  );
}

function getGameScore(
  game,
  side
) {
  if (side === "away") {
    return toNumber(
      game.visitor_team_score ??
      game.away_team_score ??
      game.away_score
    );
  }

  return toNumber(
    game.home_team_score ??
    game.home_score
  );
}

function getRecordValue(
  record,
  key
) {
  return toNumber(
    record?.[key]
  );
}

function normalizeTeamCode(code) {
  const normalized =
    String(code || "")
      .trim()
      .toUpperCase();

  return (
    TEAM_ALIASES[
      normalized
    ] || normalized
  );
}

function toNumber(value) {
  const result =
    Number(value);

  return Number.isFinite(result)
    ? result
    : 0;
}

function clamp(
  value,
  minimum,
  maximum
) {
  return Math.min(
    maximum,
    Math.max(
      minimum,
      value
    )
  );
}

function roundThree(value) {
  return (
    Math.round(
      value * 1000
    ) / 1000
  );
}

// Shared Supabase prediction ledger actions.
const handlePredictionLedger = createPredictionLedgerHandler({ gradeOnRead: true });

export function createPredictionLedgerHandler({
  createClient = createServerClient,
  loadResults = loadGradingResults,
  now = () => new Date(),
  gradeOnRead = false,
  cache = providerCache,
  background = keepAlive,
} = {}) {
  return async function predictionLedgerHandler(request, response) {
    setLedgerHeaders(response);

    if (request.method === "OPTIONS") {
      return response.status(204).end();
    }
    const mode = String(request.query?.mode || "").toLowerCase();
    const backfill = mode === "backfill-grades";
    const currentGrades = mode === "grade-current";
    if ((backfill || currentGrades) && !isTrustedJob(request.headers?.authorization)) {
      return response.status(401).json({ error: "Server authorization required" });
    }
    if (currentGrades && !["GET", "POST"].includes(request.method)) {
      return response.status(405).json({ error: "Current grading requires GET or POST" });
    }
    if (backfill && request.method !== "POST") {
      return response.status(405).json({ error: "Backfill requires POST" });
    }
    if (backfill && typeof parseBody(request.body)?.dryRun !== "boolean") {
      return response.status(400).json({ error: "Explicit dryRun boolean required" });
    }
    const backfillWeek = parseBody(request.body)?.week;
    if (backfill && backfillWeek !== undefined &&
        (!Number.isInteger(backfillWeek) || backfillWeek < 4 || backfillWeek > 9)) {
      return response.status(400).json({ error: "Backfill week must be within 2026 Weeks 4-9" });
    }

    let supabase;
    try {
      supabase = createClient();
    } catch {
      console.error("Prediction ledger storage unavailable");
      return response.status(500).json({ error: "Prediction ledger storage unavailable" });
    }

    try {
      if (currentGrades) {
        return await gradeCurrentSnapshots(supabase, response, { loadResults, now: now() });
      }
      if (request.method === "GET") {
        if (gradeOnRead) gradeInBackground(supabase, { loadResults, now: now(), cache, background });
        return await readSnapshots(supabase, request, response);
      }

      if (request.method === "POST") {
        if (backfill) {
          let query = supabase.from("prediction_snapshots").select("*")
            .eq("season", 2026).gte("week", 4).lte("week", 9);
          if (backfillWeek !== undefined) query = query.eq("week", backfillWeek);
          const { data, error } = await query;
          if (error) throw new Error("Backfill prediction read failed");
          return await gradeSnapshots(supabase, {
            body: { results: (data || []).map(databaseToSnapshot) },
          }, response, { loadResults, dryRun: parseBody(request.body).dryRun, savedRows: data || [] });
        }
        // Predictions and results are written by the server's own jobs alone: one source of
        // truth, never a copy made or graded on someone's device.
        if (!isTrustedJob(request.headers?.authorization)) {
          return response.status(403).json({ error: "Predictions and results are saved by the server" });
        }
        if (!isSameOriginRequest(request)) {
          return response.status(403).json({ error: "Cross-origin writes are not allowed" });
        }

        if (String(request.query?.mode || "").toLowerCase() === "grade") {
          return await gradeSnapshots(supabase, request, response, { loadResults });
        }

        return await saveSnapshots(supabase, request, response);
      }

      response.setHeader("Allow", "GET, POST, OPTIONS");
      return response.status(405).json({ error: "Method not allowed" });
    } catch {
      console.error("Prediction ledger request failed");
      if (response.headersSent) return;
      return response.status(500).json({ error: "Prediction ledger request failed" });
    }
  };
}

const RESULTS_VIEW_COLUMNS = [
  "id", "game_key", "season", "week", "kickoff", "away_code", "home_code", "fourth_down_pick",
  "predicted_away_score", "predicted_home_score", "away_win_probability", "home_win_probability",
  "market_pick", "market_away_score", "market_home_score", "market_total", "market_spread",
  "confidence_label", "model_version", "frozen_at", "actual_away_score", "actual_home_score", "actual_winner",
  "fourth_down_correct", "market_correct", "graded_at", "created_at", "updated_at",
].join(",");

// The win probability Fourth Down gave its own pick.
export function pickedWinProbability(snapshot) {
  const pick = String(snapshot?.fourthDownPick || "").toUpperCase();
  const value = pick && pick === String(snapshot.homeCode || "").toUpperCase()
    ? snapshot.fourthDownHomeWinProbability
    : pick && pick === String(snapshot.awayCode || "").toUpperCase()
      ? snapshot.fourthDownAwayWinProbability
      : null;
  return value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
}

// The Predictions page's view (bets=display) is the same for every user, and building it re-checks
// each game's bets against the current odds (about 15 seconds for a full week). It is built once and
// shared for this long; a new prediction or result shows up within it. A copy up to an hour old is
// still served at once while a fresh one is built in the background, so after a quiet spell the
// first visitor doesn't wait the full 15 seconds either.
export const DISPLAY_VIEW_CACHE_MS = 2 * MINUTE;
export const DISPLAY_VIEW_STALE_MS = 60 * MINUTE;

// Results are saved soon after each game ends rather than waiting for the daily job: a read
// starts the server's own grading in the background at most once every few minutes across all
// server instances. It never slows the read and never takes anything from the device.
export const GRADE_ON_READ_MS = 10 * MINUTE;
const quietResponse = { status() { return this; }, json(body) { return body; } };

export function gradeInBackground(supabase, { loadResults, now, cache = providerCache, background = keepAlive }) {
  const run = cache("prediction-grading:current-run", GRADE_ON_READ_MS, async () => {
    const summary = await gradeCurrentSnapshots(supabase, quietResponse, { loadResults, now });
    return { ranAt: now.toISOString(), graded: summary?.graded?.length || 0 };
  }).catch(() => {
    console.error("Background grading failed");
    return null;
  });
  background(run);
  return run;
}

// One source of truth: the kept copy of the week records the week's version (when its predictions
// last changed) and is only served while that still matches, so a saved or re-run pick, or a new
// result, is never answered with an older copy. The version check and the kept copy are read at
// the same time, so a visit costs one round trip, not two; a mismatch rebuilds the copy first.
export async function readDisplayView(supabase, request, season, week, load, cache = providerCache) {
  const key = displayViewCacheKey(request.query, season, week);
  const build = displayViewBuilder(supabase, season, week, load);
  const [version, kept] = await Promise.all([
    weekVersion(supabase, season, week),
    cache(key, DISPLAY_VIEW_CACHE_MS, build, { staleMs: DISPLAY_VIEW_STALE_MS }),
  ]);
  const current = kept?.version === version ? kept : await cache.rebuild(key, build);
  // "Still current?": a device that already holds this exact copy is told so, and downloads nothing.
  if (current.hash && String(request.query?.have || "") === current.hash) {
    return { unchanged: true, hash: current.hash, count: current.count };
  }
  const view = { ...current };
  delete view.version;
  return view;
}

const GAME_OVER_AFTER_MS = 4 * 60 * MINUTE;

// Builds the Predictions page's copy of a week: the week's version (see weekVersion), a fingerprint
// of what is shown (hash), and each game as a small list row (listViewSnapshot).
function displayViewBuilder(supabase, season, week, load) {
  return async () => {
    const version = await weekVersion(supabase, season, week);
    const [{ selectTdModelPick }, { tdBettingDisplay }] = await Promise.all([
      import("../../src/services/bestBetsService.js"), import("../../src/services/playerBetDiagnostics.js")]);
    const now = new Date();
    const slim = slimDisplaySnapshots(await load());
    const snapshots = slim.snapshots.map((snapshot) => listViewSnapshot(snapshot, now, { selectTdModelPick, tdBettingDisplay }));
    return { ...slim, snapshots, version, hash: displayHash(snapshots) };
  };
}

const LIST_VIEW_DROPPED = ["personnelViews", "playerProjections", "predictionPayload", "lockProvenance", "generationMarketDependencies"];
const CORE_ODDS_MARKETS = new Set(["h2h", "spreads", "totals"]);
const DIAGNOSTIC_SUMMARY = ["playerFailureCounts", "playerMarkets", "matchedPlayerMarkets"];

// One game as the Predictions page shows it, about a tenth of the stored row. The page never reads
// the player lists, the model's full working or the bookmakers' player-prop prices, so they stay on
// the server; the Matchup page reads its own full copy of the game. What the page used to work out
// from them (the TD pick and its explanation) is worked out here instead, so every device shows the
// same answer and none works anything out itself. listView marks the row as display-ready.
export function listViewSnapshot(snapshot, now, { selectTdModelPick, tdBettingDisplay }) {
  const dataQuality = snapshot.dataQuality && typeof snapshot.dataQuality === "object" ? snapshot.dataQuality : {};
  let bestBets = snapshot.bestBets || dataQuality.bestBetsPayload ||
    (typeof dataQuality.bestBets === "object" ? dataQuality.bestBets : null);
  if (bestBets) {
    // A finished game keeps its bets exactly as saved.
    const finished = isCompletedResult(snapshot) || now.getTime() >= Date.parse(snapshot.kickoff) + GAME_OVER_AFTER_MS;
    const rest = { ...bestBets };
    delete rest.quarantinedOffers;
    if (!finished) {
      rest.anytimeTdModelPick = bestBets.anytimeTdModelPick ?? selectTdModelPick({
        game: snapshot, playerProjections: snapshot.playerProjections, personnelViews: snapshot.personnelViews });
      rest.anytimeTdScorer = tdBettingDisplay(bestBets.anytimeTdScorer, now, { ...snapshot, bestBets });
    }
    const diagnostics = bestBets.marketDiagnostics;
    if (diagnostics && typeof diagnostics === "object") {
      rest.marketDiagnostics = Object.fromEntries(DIAGNOSTIC_SUMMARY.filter((key) => key in diagnostics)
        .map((key) => [key, diagnostics[key]]));
    }
    bestBets = rest;
  }
  const row = { ...snapshot, bestBets, dataQuality: dataQuality.weather ? { weather: dataQuality.weather } : {}, listView: true };
  for (const key of LIST_VIEW_DROPPED) delete row[key];
  if (row.game?.oddsEvent) row.game = { ...row.game, oddsEvent: coreOddsEvent(row.game.oddsEvent) };
  return row;
}

// The main lines only (head to head, line and total), which is all the page and Matchup read from it.
export function coreOddsEvent(event) {
  if (!event || typeof event !== "object" || !Array.isArray(event.bookmakers)) return event;
  return { ...event, bookmakers: event.bookmakers.map((book) => ({
    ...book, markets: (book.markets || []).filter((market) => CORE_ODDS_MARKETS.has(market?.key)) })) };
}

// A fingerprint of what the page shows. Times that only record when the server last checked
// (…AsOf) are left out, so a re-check that changes nothing keeps the same fingerprint.
export function displayHash(snapshots) {
  const json = JSON.stringify(snapshots, (key, value) => (/AsOf$/.test(key) ? undefined : value));
  return createHash("sha1").update(json).digest("hex").slice(0, 20);
}

// Builds a week's Predictions copy right after its predictions or results are saved, so no visitor
// waits for a rebuild. Saves arrive in bursts (a whole week, a game at a time), so the rebuild waits
// until the burst has been quiet for a moment and then runs once.
const WEEK_VIEW_QUIET_MS = 1500;
const pendingWeekViews = new Map();
export function refreshWeekDisplayView(supabase, season, week, { cache = providerCache, background = keepAlive, quietMs = WEEK_VIEW_QUIET_MS } = {}) {
  const seasonNumber = Number(season), weekNumber = Number(week);
  if (!(Number.isInteger(seasonNumber) && seasonNumber > 0 && Number.isInteger(weekNumber) && weekNumber > 0)) return Promise.resolve(null);
  const id = `${seasonNumber}:${weekNumber}`;
  const pending = pendingWeekViews.get(id);
  if (pending) { clearTimeout(pending.timer); pending.timer = setTimeout(pending.run, quietMs); return pending.promise; }
  const entry = {};
  entry.promise = new Promise((resolve) => {
    entry.run = () => {
      pendingWeekViews.delete(id);
      const query = { season: String(seasonNumber), week: String(weekNumber), bets: "display" };
      const load = () => loadSnapshotList(supabase, { query }, seasonNumber, weekNumber);
      cache.rebuild(displayViewCacheKey(query, seasonNumber, weekNumber), displayViewBuilder(supabase, seasonNumber, weekNumber, load))
        .then(resolve, () => { console.error("Week view rebuild failed"); resolve(null); });
    };
  });
  entry.timer = setTimeout(entry.run, quietMs);
  pendingWeekViews.set(id, entry);
  background(entry.promise);
  return entry.promise;
}

async function readSnapshots(supabase, request, response) {
  const season = ledgerIntegerOrNull(request.query?.season);
  const week = ledgerIntegerOrNull(request.query?.week);
  if ((request.query?.season !== undefined && (season === null || season < 2000)) ||
    (request.query?.week !== undefined && (week === null || week < 1 || week > 18))) {
    return response.status(400).json({ error: "Invalid prediction season or week" });
  }
  try {
    const load = () => loadSnapshotList(supabase, request, season, week);
    const displayView = request.query?.bets === "display" && !ledgerGameFilter(request.query);
    const result = displayView ? await readDisplayView(supabase, request, season, week, load) : await load();
    return response.status(200).json({ ...result, source: "supabase" });
  } catch (error) {
    // A database read error is reported as before; anything unexpected goes to the outer handler.
    if (error?.ledgerReadFailed) return response.status(500).json({ error: error.message });
    throw error;
  }
}

export function ledgerGameFilter(query) {
  const code = (value) => String(value || "").trim().toUpperCase();
  const away = code(query?.away), home = code(query?.home);
  return /^[A-Z]{2,3}$/.test(away) && /^[A-Z]{2,3}$/.test(home) && away !== home ? { away, home } : null;
}

export function displayViewCacheKey(query, season, week) {
  const view = String(query?.view || "").toLowerCase() === "results" ? "results" : "full";
  return `predictions-list:${season}:${week}:${view}`;
}

// When the week's saved predictions last changed: the newest save (updated_at) or result
// (graded_at, which a grade writes without touching updated_at), plus the row count, so a new or
// removed game counts too. One small read of two plain columns.
export async function weekVersion(supabase, season, week) {
  const versionRead = () => {
    let query = supabase.from("prediction_snapshots").select("updated_at,graded_at");
    if (season !== null) query = query.eq("season", season);
    if (week !== null) query = query.eq("week", week);
    return query;
  };
  // Late team news is part of what the page shows, so a new update is a new version too. Read at
  // the same time; a failed or missing news read leaves the version as the predictions alone.
  const newsRead = season !== null && week !== null
    ? Promise.resolve().then(() => supabase.from("prediction_news_updates").select("generated_at")
      .eq("season", season).eq("week", week)).then((answer) => answer, () => null)
    : null;
  const [data, updates] = await Promise.all([readWithRetry(versionRead), newsRead]);
  const newest = (data || []).reduce((latest, row) => Math.max(latest,
    Date.parse(row.updated_at) || 0, Date.parse(row.graded_at) || 0), 0);
  const news = updates?.error ? 0 : (updates?.data || []).reduce((latest, row) => Math.max(latest, Date.parse(row.generated_at) || 0), 0);
  return `${data?.length || 0}-${newest}${news ? `-n${news}` : ""}`;
}

// Drops what the browser never reads from the display view, about half its size: the copies of
// the prediction and bets kept inside dataQuality (the app reads the top-level ones first and only
// falls back to these), and the model's input evidence (stored for audit, never shown).
export function slimDisplaySnapshots(result) {
  return {
    ...result,
    snapshots: result.snapshots.map((snapshot) => {
      const slim = { ...snapshot };
      if (slim.dataQuality && typeof slim.dataQuality === "object") {
        const dataQuality = { ...slim.dataQuality };
        if (slim.predictionPayload) delete dataQuality.predictionPayload;
        if (slim.bestBets) delete dataQuality.bestBetsPayload;
        slim.dataQuality = dataQuality;
      }
      if (slim.predictionPayload && typeof slim.predictionPayload === "object" && "inputEvidence" in slim.predictionPayload) {
        slim.predictionPayload = { ...slim.predictionPayload };
        delete slim.predictionPayload.inputEvidence;
      }
      return slim;
    }),
  };
}

async function readSnapshotRows(supabase, request, season, week, resultsView) {
  let query = supabase
    .from("prediction_snapshots")
    // Each row's stored detail (data_quality) is over half a megabyte, so the Results page
    // reads only the plain columns it grades from; reading every full row timed out.
    .select(resultsView ? RESULTS_VIEW_COLUMNS : "*")
    .order("week", { ascending: true })
    .order("kickoff", { ascending: true });

  if (season !== null) query = query.eq("season", season);
  if (week !== null) query = query.eq("week", week);
  // The Matchup page needs one game, not the whole week (each full row is over half a megabyte).
  const game = ledgerGameFilter(request.query);
  if (game) query = query.eq("away_code", game.away).eq("home_code", game.home);

  const { data, error } = await query;

  if (error) throw Object.assign(new Error(error.message), { ledgerReadFailed: true });
  return data;
}

async function loadSnapshotList(supabase, request, season, week) {
  const resultsView = String(request.query?.view || "").toLowerCase() === "results";
  // The Predictions page's whole week is read a game at a time (see weekPredictionRows.js).
  const weekPage = request.query?.bets === "display" && !resultsView && season !== null && week !== null && !ledgerGameFilter(request.query);
  const data = weekPage ? await readWeekRows(supabase, season, week) : await readSnapshotRows(supabase, request, season, week, resultsView);
  let snapshots = (data || []).map(databaseToSnapshot);

  if (resultsView) {
    snapshots = snapshots.map((snapshot) => ({ ...snapshot, fourthDownWinnerProbability: snapshot.fourthDownWinnerProbability ?? pickedWinProbability(snapshot) }));
    snapshots = snapshots.map((snapshot) => ({
      id: snapshot.id,
      season: snapshot.season,
      week: snapshot.week,
      kickoff: snapshot.kickoff,
      awayCode: snapshot.awayCode,
      homeCode: snapshot.homeCode,
      fourthDownPick: snapshot.fourthDownPick,
      fourthDownAwayScore: snapshot.fourthDownAwayScore,
      fourthDownHomeScore: snapshot.fourthDownHomeScore,
      fourthDownAwayWinProbability: snapshot.fourthDownAwayWinProbability,
      fourthDownHomeWinProbability: snapshot.fourthDownHomeWinProbability,
      fourthDownWinnerProbability: snapshot.fourthDownWinnerProbability,
      confidenceLabel: snapshot.confidenceLabel,
      oddsPick: snapshot.oddsPick,
      marketAwayScore: snapshot.marketAwayScore,
      marketHomeScore: snapshot.marketHomeScore,
      marketGameTotal: snapshot.marketGameTotal,
      marketSpread: snapshot.marketSpread,
      actualAwayScore: snapshot.actualAwayScore,
      actualHomeScore: snapshot.actualHomeScore,
      actualWinner: snapshot.actualWinner,
      fourthDownCorrect: snapshot.fourthDownCorrect,
      oddsCorrect: snapshot.oddsCorrect,
      gradedAt: snapshot.gradedAt,
      resultUpdatedAt: snapshot.resultUpdatedAt,
      resultSource: snapshot.resultSource,
      savedBeforeKickoff: snapshot.savedBeforeKickoff,
      snapshotAt: snapshot.snapshotAt,
      generatedAt: snapshot.generatedAt,
      updatedAt: snapshot.updatedAt,
      modelVersion: snapshot.modelVersion,
      modelKey: snapshot.modelKey,
      authoritative: snapshot.authoritative,
      shared: true,
    }));
  }
  if (request.query?.bets === "display") {
    const { resultGameKey, isValidCompletedResult } = await import("../../src/services/gameResults.js");
    const historicalGames = new Set(String(request.query?.historicalGames || "").split(","));
    const now = new Date();
    // A game is over well within four hours of kickoff; its bets are then kept as saved.
    const over = (snapshot) => now.getTime() >= Date.parse(snapshot.kickoff) + GAME_OVER_AFTER_MS;
    const { getCurrentWeekWindow } = await import("./odds.js");
    if (season === 2026 && week === getCurrentWeekWindow(now.getTime()).week) {
      const needsDisplayAssessment = (snapshot) => completePrediction(snapshot) &&
        !isValidCompletedResult(snapshot) && !historicalGames.has(resultGameKey(snapshot)) && !over(snapshot);
      const { readPredictionOdds, refreshSavedBestBets } = await import("../../api-lib/serverPredictions.js");
      const odds = snapshots.some(needsDisplayAssessment) ? await readPredictionOdds(supabase, now) : null;
      snapshots = snapshots.map((snapshot) => {
        if (!needsDisplayAssessment(snapshot)) return snapshot;
        return refreshSavedBestBets(snapshot, odds, now, { displayOnly: true });
      });
    }
  }
  if (!resultsView && season !== null && week !== null && snapshots.length) {
    snapshots = await withNewsUpdates(supabase, snapshots, season, week);
  }
  return { snapshots, count: data?.length || 0 };
}

// Late team news beside each saved pick (api-lib/predictionNewsUpdates.js). Shown only before
// kickoff; a missing table or failed read leaves the picks exactly as they are.
async function withNewsUpdates(supabase, snapshots, season, week) {
  try {
    const { readNewsUpdates, displayNewsUpdate } = await import("../../api-lib/predictionNewsUpdates.js");
    const updates = await readNewsUpdates(supabase, season, week);
    if (!updates.size) return snapshots;
    const now = Date.now();
    return snapshots.map((snapshot) => {
      const update = Date.parse(snapshot.kickoff) > now
        ? displayNewsUpdate(updates.get(`${snapshot.awayCode}:${snapshot.homeCode}`), snapshot) : null;
      return update ? { ...snapshot, newsUpdate: update } : snapshot;
    });
  } catch {
    return snapshots;
  }
}

async function saveSnapshots(supabase, request, response) {
  const body = parseBody(request.body);
  const supplied = Array.isArray(body?.snapshots)
    ? body.snapshots
    : body?.snapshot
      ? [body.snapshot]
      : [];

  if (!supplied.length) {
    return response.status(400).json({ error: "No prediction snapshots supplied" });
  }

  const valid = supplied
    .map((snapshot) => ({ ...normaliseSnapshot(snapshot), authoritative: false, shared: false }));
  if (valid.some((snapshot) => !(
      snapshot.season >= 2000 &&
      snapshot.week >= 1 && snapshot.week <= 18 &&
      snapshot.awayCode &&
      snapshot.homeCode &&
      snapshot.awayCode !== snapshot.homeCode &&
      snapshot.kickoff && Number.isFinite(Date.parse(snapshot.kickoff))
    ))) {
    return response.status(400).json({ error: "Invalid prediction snapshot supplied" });
  }

  const saved = [];
  const rejected = [];

  const distinct = new Map();
  for (const incoming of valid) {
    const key = `${incoming.season}:${incoming.week}:${incoming.awayCode}:${incoming.homeCode}`;
    const existing = distinct.get(key);
    if (!existing || !retainPrediction(existing, incoming, new Date())) distinct.set(key, incoming);
  }
  for (const incoming of distinct.values()) {
    const { data: existing, error: existingError } = await supabase
      .from("prediction_snapshots")
      .select("*")
      .eq("season", incoming.season)
      .eq("week", incoming.week)
      .eq("away_code", incoming.awayCode)
      .eq("home_code", incoming.homeCode)
      .maybeSingle();

    if (existingError) {
      rejected.push({ gameKey: incoming.gameKey, reason: existingError.message });
      continue;
    }

    const now = Date.now();
    const kickoffTime = new Date(incoming.kickoff).getTime();
    const existingSnapshot = existing ? databaseToSnapshot(existing) : null;
    const existingFrozen = Boolean(existing?.frozen_at) ||
      (Number.isFinite(kickoffTime) && now >= kickoffTime && hasPrediction(existingSnapshot));

    const incomingHasFinal = hasFinalResult(incoming);
    const existingHasFinal = hasFinalResult(existingSnapshot);

    // Preserve complete predictions, not merely the first pair of saved scores.
    if (!incomingHasFinal && retainPrediction(existingSnapshot, incoming, new Date(now))) {
      saved.push(existingSnapshot);
      continue;
    }

    if (existingFrozen && !incomingHasFinal && hasPrediction(existingSnapshot)) {
      saved.push(existingSnapshot);
      continue;
    }

    let merged = completePrediction(incoming) && !completePrediction(existingSnapshot)
      ? { ...existingSnapshot, ...incoming }
      : mergeSnapshots(existingSnapshot, incoming);

    if (existingHasFinal && !incomingHasFinal) {
      merged = mergeSnapshots(incoming, existingSnapshot);
    }

    if (Number.isFinite(kickoffTime) && now >= kickoffTime && hasPrediction(merged)) {
      merged.savedBeforeKickoff = true;
      merged.frozenAt = existing?.frozen_at || incoming.frozenAt || incoming.snapshotAt || incoming.kickoff;
    }

    delete merged.authoritative;
    delete merged.lockProvenance;
    // A browser cannot remove a server-owned marker, including when adding results.
    if (existingSnapshot?.authoritative) {
      const results = Object.fromEntries([
        "actualWinner", "actualAwayScore", "actualHomeScore", "fourthDownCorrect", "marketCorrect",
        "gradedAt", "frozenAt", "savedBeforeKickoff",
      ].filter((key) => merged[key] !== undefined).map((key) => [key, merged[key]]));
      merged = { ...existingSnapshot, ...results };
    }
    const { data, error } = await writePredictionVersion(supabase, merged, existing);

    if (error) {
      rejected.push({ gameKey: incoming.gameKey, reason: error.message });
    } else {
      saved.push(databaseToSnapshot(data));
    }
  }

  return response.status(rejected.length && !saved.length ? 500 : 200).json({
    saved,
    rejected,
    count: saved.length,
  });
}

async function loadGradingResults(season, week) {
  const { createScheduleHandler } = await import("./schedule.js");
  let status = 200, body;
  await createScheduleHandler()({
    method: "GET", query: { season: String(season), week: String(week), results: "1" },
  }, {
    setHeader() {},
    status(code) { status = code; return this; },
    json(value) { body = value; return this; },
  });
  if (status !== 200 || !Array.isArray(body?.games) ||
      Number(body.season) !== season || Number(body.week) !== week) {
    throw new Error("Verified final results unavailable");
  }
  return body.games;
}

async function gradeCurrentSnapshots(supabase, response, { loadResults, now }) {
  const { getCurrentWeekWindow } = await import("./odds.js");
  // Use the existing Tuesday-noon schedule window, including Monday night finals.
  const window = getCurrentWeekWindow(now.getTime() - 5 * 60 * 60 * 1000);
  const start = new Date(window.start);
  const season = start.getUTCFullYear() - (start.getUTCMonth() < 2 ? 1 : 0);
  const context = { season, week: window.week, examined: 0, eligible: 0, deferred: [] };
  let eligible = [];
  if (now.getTime() >= window.start && now.getTime() < window.end) {
    const { data, error } = await supabase.from("prediction_snapshots").select("*")
      .eq("season", season).eq("week", window.week).is("graded_at", null);
    if (error) throw new Error("Current grading prediction read failed");
    context.examined = data?.length || 0;
    eligible = (data || []).filter((row) => {
      const snapshot = databaseToSnapshot(row);
      if (hasFinalResult(snapshot)) return false;
      const kickoff = Date.parse(snapshot.kickoff);
      const reason = snapshot.authoritative !== true ? "Non-authoritative prediction"
        : !Number.isFinite(kickoff) ? "Missing valid kickoff"
        : now.getTime() < kickoff + 3 * 60 * 60 * 1000 ? "Before plausible completion" : null;
      if (reason) {
        context.deferred.push({ id: row.id, reason });
        return false;
      }
      return true;
    });
    context.eligible = eligible.length;
  }
  return gradeSnapshots(supabase, {
    body: { results: eligible.map(databaseToSnapshot) },
  }, response, { loadResults, savedRows: eligible, context });
}

async function gradeSnapshots(supabase, request, response, { loadResults, dryRun = false, savedRows, context = {} }) {
  const body = parseBody(request.body);
  const rows = Array.isArray(body?.results) ? body.results : [];
  const graded = [];
  const rejected = [];
  const pending = [];
  const unchanged = [];
  const gamesByWeek = new Map();
  if (!rows.length) {
    return response.status(200).json({ ...context, graded, rejected, pending, unchanged, count: 0, dryRun });
  }

  for (const result of rows) {
    const season = ledgerIntegerOrNull(result?.season);
    const week = ledgerIntegerOrNull(result?.week);
    const awayCode = ledgerNormaliseTeam(result?.awayCode);
    const homeCode = ledgerNormaliseTeam(result?.homeCode);
    const identity = { season, week, awayCode, homeCode };
    if (
      season === null ||
      season < 2000 ||
      week === null ||
      week < 1 || week > 18 ||
      !awayCode ||
      !homeCode ||
      awayCode === homeCode
    ) {
      rejected.push({ result: identity, reason: "Invalid result" });
      continue;
    }

    const read = savedRows ? {
      data: savedRows.find((row) => row.season === season && row.week === week &&
        row.away_code === awayCode && row.home_code === homeCode), error: null,
    } : await supabase
      .from("prediction_snapshots")
      .select("*")
      .eq("season", season)
      .eq("week", week)
      .eq("away_code", awayCode)
      .eq("home_code", homeCode)
      .maybeSingle();
    const { data: existing, error: readError } = read;

    if (readError || !existing) {
      rejected.push({
        result: identity,
        reason: readError?.message || "Prediction not found",
      });
      continue;
    }
    const existingSnapshot = databaseToSnapshot(existing);
    if (hasFinalResult(existingSnapshot)) {
      unchanged.push(gradingSummary(existingSnapshot));
      continue;
    }
    const weekKey = `${season}:${week}`;
    if (!gamesByWeek.has(weekKey)) {
      // Cache the promise too: one failed week is reported, not repeatedly fetched.
      gamesByWeek.set(weekKey, Promise.resolve().then(() => loadResults(season, week)));
    }
    let games;
    try { games = await gamesByWeek.get(weekKey); }
    catch {
      rejected.push({ result: identity, reason: "Verified final results unavailable" });
      continue;
    }
    const matches = games.filter((game) =>
      Number(game.season?.year ?? game.season ?? season) === season &&
      Number(game.week?.number ?? game.week) === week &&
      getResultTeamCode(game, "away") === awayCode && getResultTeamCode(game, "home") === homeCode);
    if (matches.length !== 1) {
      rejected.push({ result: identity, reason: "Verified result identity missing or ambiguous" });
      continue;
    }
    const game = matches[0];
    const awayScore = getResultScore(game, "away");
    const homeScore = getResultScore(game, "home");
    if (!isFinalGame(game) || awayScore === null || homeScore === null) {
      pending.push(gradingSummary(existingSnapshot));
      continue;
    }

    const actualWinner =
      awayScore === homeScore
        ? "TIE"
        : awayScore > homeScore
          ? awayCode
          : homeCode;

    const fourthDownCorrect = existing.fourth_down_pick
      ? ledgerNormaliseTeam(existing.fourth_down_pick) === actualWinner
      : null;

    const marketCorrect = existing.market_pick
      ? ledgerNormaliseTeam(existing.market_pick) === actualWinner
      : null;

    const gradedAt = new Date().toISOString();
    const patch = {
      actual_away_score: awayScore,
      actual_home_score: homeScore,
      actual_winner: actualWinner,
      fourth_down_correct: fourthDownCorrect,
      market_correct: marketCorrect,
      graded_at: gradedAt,
    };
    if (dryRun) {
      graded.push(gradingSummary(databaseToSnapshot({ ...existing, ...patch })));
      continue;
    }
    let update = supabase
      .from("prediction_snapshots")
      .update(patch).eq("id", existing.id);
    update = existing.updated_at ? update.eq("updated_at", existing.updated_at) : update.is("updated_at", null);
    update = existing.graded_at ? update.eq("graded_at", existing.graded_at) : update.is("graded_at", null);
    const { data, error } = await update.select("*").maybeSingle();

    if (error || !data) {
      rejected.push({ result: identity, reason: error?.message || "Prediction changed concurrently; retry grading" });
    } else {
      graded.push(gradingSummary(databaseToSnapshot(data)));
      afterPredictionWrite(supabase, data.season, data.week);
    }
  }

  function gradingSummary(snapshot) {
    return Object.fromEntries(["id", "season", "week", "awayCode", "homeCode", "actualAwayScore",
      "actualHomeScore", "actualWinner", "fourthDownCorrect", "oddsCorrect", "gradedAt"]
      .map((key) => [key, snapshot[key]]));
  }

  return response
    .status(rejected.length && !graded.length ? 500 : 200)
    .json({
      ...context,
      graded,
      rejected,
      pending,
      unchanged,
      count: graded.length,
      dryRun,
    });
}

function createServerClient() {
  const url = process.env.SUPABASE_URL;
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SECRET_KEY;

  if (!url || !key) {
    throw new Error("Supabase server environment variables are missing");
  }

  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export async function writePredictionVersion(client, snapshot, existing) {
  const row = snapshotToDatabase(normaliseSnapshot(snapshot), existing?.id);
  const table = client.from("prediction_snapshots");
  let query;
  if (existing) {
    query = table.update(row).eq("id", existing.id);
    query = existing.updated_at ? query.eq("updated_at", existing.updated_at) : query.is("updated_at", null);
  } else {
    query = table.insert(row);
  }
  const { data, error } = await query.select("*").maybeSingle();
  if (data && !error) afterPredictionWrite(client, data.season, data.week);
  return { data, error: error || (!data ? { code: "CONCURRENT_WRITE", message: "Prediction changed concurrently; retry the refresh" } : null) };
}

// Every save of a prediction or result rebuilds that week's Predictions copy straight after (see
// refreshWeekDisplayView). Skipped inside the test runner, whose fake databases it would read.
export function afterPredictionWrite(client, season, week) {
  if (globalThis.process?.env?.NODE_TEST_CONTEXT) return null;
  return refreshWeekDisplayView(client, season, week);
}

export function snapshotToDatabase(snapshot, existingId) {
  const now = new Date().toISOString();
  const kickoffTime = new Date(snapshot.kickoff).getTime();
  const frozenAt = snapshot.frozenAt ||
    (snapshot.savedBeforeKickoff && Number.isFinite(kickoffTime) && Date.now() >= kickoffTime
      ? snapshot.snapshotAt || snapshot.kickoff
      : null);

  return {
    ...(existingId ? { id: existingId } : {}),
    season: snapshot.season,
    week: snapshot.week,
    game_key: snapshot.gameKey,
    kickoff: snapshot.kickoff,
    away_code: snapshot.awayCode,
    home_code: snapshot.homeCode,
    fourth_down_pick: nullableText(snapshot.fourthDownPick),
    predicted_away_score: ledgerNullableNumber(snapshot.fourthDownAwayScore),
    predicted_home_score: ledgerNullableNumber(snapshot.fourthDownHomeScore),
    away_win_probability: ledgerNullableNumber(snapshot.fourthDownAwayWinProbability),
    home_win_probability: ledgerNullableNumber(snapshot.fourthDownHomeWinProbability),
    market_pick: nullableText(snapshot.oddsPick),
    market_away_score: ledgerNullableNumber(snapshot.marketAwayScore),
    market_home_score: ledgerNullableNumber(snapshot.marketHomeScore),
    market_total: ledgerNullableNumber(snapshot.marketGameTotal),
    market_spread: ledgerNullableNumber(snapshot.marketSpread),
    confidence_score: ledgerNullableNumber(snapshot.confidenceScore),
    confidence_label: nullableText(snapshot.confidenceLabel),
    model_version: nullableText(snapshot.modelVersion),
    data_quality: {
      snapshot,
      quality: snapshot.dataQuality || null,
    },
    active_layers: snapshot.activeLayers || null,
    frozen_at: frozenAt,
    actual_away_score: ledgerNullableNumber(snapshot.actualAwayScore),
    actual_home_score: ledgerNullableNumber(snapshot.actualHomeScore),
    actual_winner: nullableText(snapshot.actualWinner),
    fourth_down_correct: nullableBoolean(snapshot.fourthDownCorrect),
    market_correct: nullableBoolean(snapshot.oddsCorrect),
    graded_at: snapshot.gradedAt || null,
    updated_at: now,
  };
}

export function databaseToSnapshot(row) {
  const stored = row?.data_quality?.snapshot || {};

  return normaliseSnapshot({
    ...stored,
    databaseId: row.id,
    id: stored.id || row.game_key,
    season: row.season,
    week: row.week,
    gameKey: row.game_key,
    kickoff: row.kickoff,
    awayCode: row.away_code,
    homeCode: row.home_code,
    fourthDownPick: row.fourth_down_pick,
    fourthDownAwayScore: row.predicted_away_score,
    fourthDownHomeScore: row.predicted_home_score,
    fourthDownAwayWinProbability: row.away_win_probability,
    fourthDownHomeWinProbability: row.home_win_probability,
    oddsPick: row.market_pick,
    marketAwayScore: row.market_away_score,
    marketHomeScore: row.market_home_score,
    marketGameTotal: row.market_total,
    marketSpread: row.market_spread,
    confidenceScore: row.confidence_score,
    confidenceLabel: row.confidence_label,
    modelVersion: row.model_version,
    dataQuality: row?.data_quality?.quality || stored.dataQuality || null,
    activeLayers: row.active_layers,
    frozenAt: row.frozen_at,
    savedBeforeKickoff: stored.savedBeforeKickoff ?? Boolean(row.frozen_at),
    actualAwayScore: row.actual_away_score,
    actualHomeScore: row.actual_home_score,
    actualWinner: row.actual_winner,
    fourthDownCorrect: row.fourth_down_correct,
    oddsCorrect: row.market_correct,
    gradedAt: row.graded_at,
    snapshotAt: stored.snapshotAt || row.created_at,
    updatedAt: row.updated_at,
    shared: true,
  });
}

function mergeSnapshots(existing, incoming) {
  if (!existing) return incoming;
  if (!incoming) return existing;

  const existingFinal = hasFinalResult(existing);
  const incomingFinal = hasFinalResult(incoming);

  if (existingFinal && !incomingFinal) return { ...incoming, ...existing };
  if (incomingFinal && !existingFinal) return { ...existing, ...incoming };

  const existingTime = new Date(existing.updatedAt || existing.snapshotAt || 0).getTime() || 0;
  const incomingTime = new Date(incoming.updatedAt || incoming.snapshotAt || 0).getTime() || 0;

  return incomingTime >= existingTime
    ? { ...existing, ...incoming }
    : { ...incoming, ...existing };
}

export function normaliseSnapshot(snapshot) {
  const kickoff = snapshot?.kickoff || snapshot?.date || snapshot?.datetime || null;
  const season = ledgerIntegerOrNull(snapshot?.season) || getSeason(kickoff);
  const week = ledgerIntegerOrNull(snapshot?.week) || 0;
  const awayCode = ledgerNormaliseTeam(snapshot?.awayCode);
  const homeCode = ledgerNormaliseTeam(snapshot?.homeCode);
  const gameKey = snapshot?.gameKey || `${season}:${week}:${awayCode}:${homeCode}`;

  return {
    ...snapshot,
    id: snapshot?.id || gameKey,
    gameKey,
    season,
    week,
    kickoff,
    awayCode,
    homeCode,
  };
}

function hasPrediction(snapshot) {
  return Boolean(
    snapshot &&
    Number.isFinite(Number(snapshot.fourthDownAwayScore)) &&
    Number.isFinite(Number(snapshot.fourthDownHomeScore))
  );
}

function hasFinalResult(snapshot) {
  return Boolean(
    snapshot?.actualWinner &&
    snapshot.actualAwayScore !== null && snapshot.actualAwayScore !== undefined && snapshot.actualAwayScore !== "" &&
    snapshot.actualHomeScore !== null && snapshot.actualHomeScore !== undefined && snapshot.actualHomeScore !== "" &&
    Number.isFinite(Number(snapshot.actualAwayScore)) &&
    Number.isFinite(Number(snapshot.actualHomeScore))
  );
}

function getSeason(kickoff) {
  const date = new Date(kickoff || 0);
  return Number.isNaN(date.getTime()) ? 2026 : date.getUTCFullYear();
}

function ledgerNormaliseTeam(value) {
  const code = String(value || "").trim().toUpperCase();
  return ({
    WAS: "WSH",
    LA: "LAR",
    JAC: "JAX",
    OAK: "LV",
    SD: "LAC",
    STL: "LAR",
  })[code] || code;
}

function ledgerNullableNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function nullableText(value) {
  return value === null || value === undefined || value === "" ? null : String(value);
}

function nullableBoolean(value) {
  return typeof value === "boolean" ? value : null;
}

function ledgerIntegerOrNull(value) {
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}

function parseBody(body) {
  if (typeof body === "string") {
    try {
      return JSON.parse(body);
    } catch {
      return null;
    }
  }
  return body || null;
}

function isSameOriginRequest(request) {
  const origin = request.headers?.origin;
  const host = request.headers?.host;
  if (!origin || !host) return false;

  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function setLedgerHeaders(response) {
  response.setHeader("Cache-Control", "no-store, max-age=0");
  response.setHeader("Content-Type", "application/json; charset=utf-8");
}


