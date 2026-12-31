import dataset from "./nflverse-team-metrics.js";
import { validDepthLineup, weeklyDepthCutoffs } from "../../api-lib/depthCharts.js";
import { buildPersonnelView, canonicalPosition, normalizeAvailability } from "../../api-lib/personnelView.js";

const ADVANCED_PASSING_URL =
  "https://api.balldontlie.io/nfl/v1/advanced_stats/passing";

const TEAM_ALIASES = {
  WAS: "WSH",
  LA: "LAR",
  OAK: "LV",
  SD: "LAC",
  STL: "LAR",
};

const POSITION_WEIGHTS = {
  QB: 0,
  LT: 0.42,
  RT: 0.32,
  OT: 0.34,
  T: 0.34,
  C: 0.24,
  G: 0.18,
  OG: 0.18,
  EDGE: 0.36,
  DE: 0.3,
  OLB: 0.25,
  DT: 0.2,
  NT: 0.16,
  CB: 0.3,
  DB: 0.22,
  S: 0.18,
  FS: 0.18,
  SS: 0.18,
  WR: 0.2,
  TE: 0.13,
  LB: 0.14,
  ILB: 0.14,
  MLB: 0.14,
  RB: 0.08,
  FB: 0.05,
};

// When the shared Sleeper list was downloaded (api-lib/sleeperPlayers.js).
let playerCacheFetchedAt = null;

import { withApprovedUser } from "../../api-lib/authorization.js";
import { DAY, HOUR, providerCache } from "../../api-lib/serverCache.js";
import { loadSleeperPlayers } from "../../api-lib/sleeperPlayers.js";
import { seasonYearOf } from "../../src/services/seasonWeeks.js";

export default withApprovedUser(handler);
export async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({
      error: "Method not allowed",
    });
  }

  const away = normalizeTeam(req.query.away);
  const home = normalizeTeam(req.query.home);
  const season = Number(
    req.query.season || seasonYearOf(Date.now())
  );

  if (!away || !home) {
    return res.status(400).json({
      error: "away and home team abbreviations are required",
    });
  }

  if (!Number.isInteger(season)) {
    return res.status(400).json({
      error: "Invalid season",
    });
  }

  let cutoff = null;
  if (req.query.week != null) {
    const week = Number(req.query.week);
    if (!Number.isInteger(week) || week < 1 || week > 19) {
      return res.status(400).json({ error: "Invalid prediction week" });
    }
    try {
      cutoff = req.predictionCutoff || await fetchPersonnelCutoff(season, week);
    } catch (error) {
      console.error("Personnel cutoff unavailable", error);
    }
    // Sleeper provides current state, not an as-of injury/depth history.
    if (!cutoff || Date.now() > Date.parse(cutoff)) return res.status(200).json({
      season, week,
      cutoff,
      away: pointInTimeHealth(away, season, week),
      home: pointInTimeHealth(home, season, week),
      sourceStatus: { sleeper: false, advancedPassing: false },
      reason: "Undated live personnel/injury data excluded from weekly predictions",
    });
  }

  try {
    const [players, passing] = await Promise.all([
      getSleeperPlayers(),
      getAdvancedPassing(
        process.env.BALLDONTLIE_API_KEY,
        season
      ),
    ]);

    const leagueQbs = buildLeagueQbRatings(passing);

    return res.status(200).json({
      season,
      week: req.query.week == null ? null : Number(req.query.week),
      cutoff,
      away: buildTeamHealth(away, players, leagueQbs, season, req.query.week, cutoff),
      home: buildTeamHealth(home, players, leagueQbs, season, req.query.week, cutoff),
      sourceStatus: {
        sleeper: true,
        advancedPassing: passing.length > 0,
      },
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    return res
      .status(Number(error?.status) || 500)
      .json({
        error: "Unable to calculate QB and roster health",
        details:
          error instanceof Error
            ? error.message
            : String(error),
      });
  }
}

// A week's cutoff (its first kickoff) does not change once known: one provider call per
// week per server, shared by every matchup opened.
async function fetchPersonnelCutoff(season, week) {
  const apiKey = process.env.BALLDONTLIE_API_KEY;
  if (!apiKey) return null;
  // Only a found cutoff is kept; a missing one is asked for again next time.
  return providerCache(`personnel-cutoff:${season}:${week}`, DAY, async () => {
    const cutoff = await fetchPersonnelCutoffFromProvider(apiKey, season, week);
    if (!cutoff) throw Object.assign(new Error("No cutoff yet"), { noCutoff: true });
    return cutoff;
  }).catch((error) => { if (error?.noCutoff) return null; throw error; });
}

async function fetchPersonnelCutoffFromProvider(apiKey, season, week) {
  const url = new URL("https://api.balldontlie.io/nfl/v1/games");
  url.searchParams.set("seasons[]", String(season));
  url.searchParams.set("weeks[]", String(week));
  url.searchParams.set("per_page", "100");
  const response = await fetch(url, { headers: { Authorization: apiKey } });
  if (!response.ok) throw new Error(`Personnel schedule failed (${response.status})`);
  const body = await response.json();
  if (!Array.isArray(body.data) || body.meta?.next_cursor != null) {
    throw new Error("Personnel weekly schedule is incomplete");
  }
  return weeklyDepthCutoffs(body.data, season)[week] || null;
}

// Players on a team, shared by every server instance (api-lib/sleeperPlayers.js).
async function getSleeperPlayers() {
  const { players, fetchedAt } = await loadSleeperPlayers();
  playerCacheFetchedAt = fetchedAt;
  return Object.entries(players).map(([id, player]) => ({ id, ...player }));
}

// Season passing stats change once a week, but this route is opened for every matchup, and the
// provider pages through them several calls at a time. Shared by every user and server instance
// for 6 hours. The current BALLDONTLIE plan refuses this endpoint (401, checked 3 Dec 2026); a
// refusal is remembered for a day so a refresh of every game doesn't spend the few calls a minute
// the scheduled jobs share. "Too many requests" counts as no stats this time, the same as the
// refusal, so it can't fail a prediction. An empty answer with access (nothing yet) isn't kept.
const PASSING_TTL_MS = 6 * HOUR;
const PASSING_REFUSED_TTL_MS = DAY;

export async function getAdvancedPassing(apiKey, season, { cache = providerCache, fetchRows = fetchAdvancedPassing } = {}) {
  if (!apiKey) return [];
  return cache(`advanced-passing:v2:${season}`, (answer) => (answer.refused ? PASSING_REFUSED_TTL_MS : PASSING_TTL_MS), async () => {
    const rows = await fetchRows(apiKey, season);
    if (rows === null) return { rows: [], refused: true };
    if (!rows.length) throw Object.assign(new Error("No passing stats"), { emptyPassing: true });
    return { rows };
  }).then((answer) => answer.rows).catch((error) => {
    if (error?.emptyPassing || error?.status === 429) return [];
    throw error;
  });
}

// Rows, or null when the plan doesn't include this endpoint.

async function fetchAdvancedPassing(apiKey, season) {

  const rows = [];
  let cursor = null;

  do {
    const params = new URLSearchParams({
      season: String(season),
      week: "0",
      per_page: "100",
    });

    if (cursor != null) {
      params.set("cursor", String(cursor));
    }

    const response = await fetch(
      `${ADVANCED_PASSING_URL}?${params}`,
      {
        headers: {
          Authorization: apiKey,
          Accept: "application/json",
        },
      }
    );

    const body = await readJson(response);

    if (!response.ok) {
      if ([401, 403, 404].includes(response.status)) {
        return null;
      }

      const error = new Error(
        body.error ||
          `BALLDONTLIE returned HTTP ${response.status}`
      );

      error.status = response.status;
      throw error;
    }

    rows.push(...(body.data || []));
    cursor = body.meta?.next_cursor ?? null;
  } while (cursor != null);

  return rows;
}

export function buildTeamHealth(
  team,
  allPlayers,
  leagueQbs,
  season = Number(dataset.season),
  week = null,
  cutoff = null,
  sourceAsOf = playerCacheFetchedAt
) {
  const liveRoster = {
    team,
    sourceAsOf,
    groups: { players: allPlayers },
    leagueIdentityIndex: allPlayers.filter((player) => player.gsis_id && player.team)
      .map((player) => ({ gsisId: player.gsis_id, team: player.team })),
  };
  const lineup = Number(dataset.season) === Number(season) && week != null
    ? dataset.metricsByWeek?.[Number(week)]?.[team]?.expectedLineup
    : null;
  const personnelView = buildPersonnelView({
    team, lineup, roster: liveRoster, season, week, cutoff,
  });
  const personnelById = new Map(personnelView.players
    .filter((player) => player.gsisId)
    .map((player) => [String(player.gsisId), player]));
  const roster = allPlayers
    .filter(
      (player) =>
        normalizeTeam(player.team) === team
    )
    .map((player) => {
      const normalised = normalizePlayer(player);
      const shared = personnelById.get(String(player.gsis_id || "").trim());
      if (!shared) return {
        ...normalised,
        depth: null,
        injuryLabel: "Unknown",
        injuryProbability: 0,
        availability: null,
        availableForGame: false,
        statusKnown: false,
      };
      return {
        ...normalised,
        position: shared.position,
        depthPosition: shared.position,
        depth: shared.rank,
        injuryLabel: shared.sourceConflict ? "Unknown" : shared.status,
        injuryProbability: shared.sourceConflict ? 0 : shared.absenceProbability ?? 0,
        availability: shared.statusKnown && !shared.sourceConflict ? 1 - (shared.absenceProbability ?? 0) : null,
        availableForGame: shared.statusKnown && !shared.sourceConflict && shared.propEligible,
        statusKnown: shared.statusKnown,
      };
    })
    .sort(
      (a, b) =>
        (a.depth ?? 99) - (b.depth ?? 99)
    );

  const qbs = roster
    .filter(
      (player) => player.position === "QB"
    )
    .sort(
      (a, b) =>
        (a.depth ?? 99) - (b.depth ?? 99)
    );

  const firstTeamQbs = qbs.filter((player) => player.depth === 1);
  const chartStarterId = personnelView.quarterback.chartStarter;
  const selectedQbId = personnelView.quarterback.player?.canonicalId;
  const chartExpectedStarter = chartStarterId
    ? qbs.find((player) => player.gsisId === chartStarterId) || null
    : null;
  const selectedQb = selectedQbId
    ? qbs.find((player) => player.gsisId === selectedQbId) || null
    : null;
  const expectedStarter = chartExpectedStarter || (personnelView.quarterback.resolved ? selectedQb : null) ||
    (!chartStarterId
      ? personnelView.quarterback.liveStarter
        ? qbs.find((player) => player.gsisId === personnelView.quarterback.liveStarter) || null
        : firstTeamQbs.length === 1 ? firstTeamQbs[0] : null
      : null);
  const availableQb = personnelView.quarterback.resolved && selectedQbId
    ? qbs.find((player) => player.gsisId === selectedQbId && player.availableForGame) || null
    : null;

  const starterRating = findQbRating(
    expectedStarter,
    leagueQbs
  );

  const activeRating = findQbRating(
    availableQb,
    leagueQbs
  );

  const starterUnavailable = Boolean(
    expectedStarter &&
      (
        !expectedStarter.availableForGame ||
        !availableQb ||
        expectedStarter.id !== availableQb.id
      )
  );

  let qbPoints = 0;
  const qbReasons = [];

  if (
    expectedStarter &&
    expectedStarter.statusKnown &&
    !expectedStarter.availableForGame
  ) {
    const qualityGap =
      starterRating.score - activeRating.score;

    qbPoints = clamp(
      -0.8 - qualityGap * 0.065,
      -7.5,
      0
    );

    qbPoints *= Math.min(
      starterRating.confidence,
      activeRating.confidence + 0.2
    );

    if (availableQb) {
      qbReasons.push(
        `${expectedStarter.name} is ${expectedStarter.injuryLabel}; ` +
          `${availableQb.name} is projected to start`
      );
    } else {
      qbReasons.push(
        `${expectedStarter.name} is ${expectedStarter.injuryLabel}; ` +
          "no available replacement quarterback was identified"
      );
    }
  } else if (
    expectedStarter?.statusKnown && expectedStarter.injuryProbability > 0
  ) {
    qbPoints = -clamp(
      expectedStarter.injuryProbability * 0.9,
      0,
      0.8
    );

    qbReasons.push(
      `${expectedStarter.name} carries a ` +
        `${expectedStarter.injuryLabel} designation`
    );
  } else if (personnelView.quarterback.conflict || (expectedStarter && !expectedStarter.statusKnown)) {
    qbReasons.push(personnelView.quarterback.reason || "Quarterback availability is unknown; no medical assumption applied");
  }

  const affectedStarters = roster.filter(
    (player) =>
      player.position !== "QB" &&
      player.depth === 1 &&
      player.injuryProbability > 0
  );

  let rosterPoints = -affectedStarters.reduce(
    (total, player) => {
      const weight =
        POSITION_WEIGHTS[player.depthPosition] ||
        POSITION_WEIGHTS[player.position] ||
        0.08;

      return (
        total +
        weight * player.injuryProbability
      );
    },
    0
  );

  const unavailable = affectedStarters.filter(
    (player) =>
      player.injuryProbability >= 0.75
  );

  const tackleCount = unavailable.filter(
    (player) =>
      ["LT", "RT", "OT", "T"].includes(
        player.depthPosition
      )
  ).length;

  const cornerCount = unavailable.filter(
    (player) => player.position === "CB"
  ).length;

  const edgeCount = unavailable.filter(
    (player) =>
      ["EDGE", "DE", "OLB"].includes(
        player.depthPosition
      )
  ).length;

  if (tackleCount >= 2) {
    rosterPoints -= 0.55;
  }

  if (cornerCount >= 2) {
    rosterPoints -= 0.45;
  }

  if (edgeCount >= 2) {
    rosterPoints -= 0.4;
  }

  rosterPoints = clamp(
    rosterPoints,
    -3.5,
    0
  );

  return {
    team,
    personnelView,

    expectedStarter: expectedStarter
      ? qbSummary(
          expectedStarter,
          starterRating
        )
      : null,

    projectedStarter: availableQb
      ? qbSummary(
          availableQb,
          activeRating
        )
      : null,

    starterUnavailable,

    quarterback: {
      available: Boolean(expectedStarter && availableQb),
      points: round(qbPoints),

      confidence: expectedStarter && availableQb ? round(
        Math.min(
          starterRating.confidence,
          Math.max(
            activeRating.confidence,
            0.35
          )
        )
      ) : 0,

      reasons: qbReasons,
    },

    rosterHealth: {
      points: round(rosterPoints),
      confidence: roster.length ? 0.78 : 0,

      affectedStarters:
        affectedStarters.map((player) => ({
          name: player.name,
          position: player.depthPosition,
          status: player.injuryLabel,
          rosterStatus: player.rosterStatus,
          absenceProbability:
            player.injuryProbability,
        })),

      reasons: affectedStarters.length
        ? [
            `${affectedStarters.length} projected starter${
              affectedStarters.length === 1
                ? ""
                : "s"
            } carrying injury designations`,
          ]
        : [],
    },
  };
}

export function pointInTimeHealth(team, season, week,
  lineup = Number(dataset.season) === season ? dataset.metricsByWeek?.[week]?.[team]?.expectedLineup : null) {
  const valid = validDepthLineup(lineup, week, season);
  const personnelView = buildPersonnelView({
    team, lineup: valid ? lineup : null, cutoff: valid ? lineup.cutoff : null, season, week,
  });
  const qb = valid ? lineup.startingQuarterback : null;
  const summary = qb ? {
    id: qb.playerId, name: qb.name, depth: qb.rank, status: qb.status,
    statusKnown: qb.statusKnown, availableForGame: qb.statusKnown ? qb.available : null,
  } : null;
  const reason = valid
    ? "Point-in-time chart identified; historical injury and QB performance coverage unavailable"
    : "Validated point-in-time depth chart unavailable; regenerate the lineup artifact";
  return {
    team, expectedStarter: summary,
    personnelView,
    projectedStarter: qb?.statusKnown && qb.available ? summary : null,
    starterUnavailable: qb?.statusKnown ? !qb.available : null,
    quarterback: { available: false, points: 0, confidence: 0, reasons: [reason] },
    rosterHealth: { available: false, points: 0, confidence: 0, affectedStarters: [], reasons: [reason] },
  };
}

function buildLeagueQbRatings(rows) {
  return rows.map((row) => {
    const attempts = number(row.attempts);
    const games = Math.max(
      1,
      number(row.games_played)
    );

    const tdRate = attempts
      ? number(row.pass_touchdowns) / attempts
      : 0;

    const intRate = attempts
      ? number(row.interceptions) / attempts
      : 0.025;

    const yardsPerAttempt = attempts
      ? number(row.pass_yards) / attempts
      : 6.8;

    const score =
      50 +
      number(
        row.completion_percentage_above_expectation
      ) *
        2.1 +
      (number(row.passer_rating, 85) - 85) *
        0.42 +
      (yardsPerAttempt - 6.8) * 5 +
      (tdRate - 0.04) * 120 -
      (intRate - 0.025) * 150;

    return {
      name: normalizeName(
        row.player?.display_name ||
          row.player?.full_name ||
          `${row.player?.first_name || ""} ${
            row.player?.last_name || ""
          }`
      ),

      team: normalizeTeam(
        row.player?.team?.abbreviation ||
          row.player?.team ||
          row.team
      ),

      score: clamp(score, 20, 90),
      attempts,
      games,

      confidence: clamp(
        attempts / 200,
        0.25,
        1
      ),

      raw: row,
    };
  });
}

function findQbRating(player, ratings) {
  if (!player) {
    return {
      score: 38,
      confidence: 0.25,
      source: "replacement baseline",
    };
  }

  const name = normalizeName(player.name);

  const match =
    ratings.find(
      (rating) =>
        rating.name === name &&
        rating.team === player.team
    ) ||
    ratings.find(
      (rating) => rating.name === name
    );

  if (match) {
    return {
      score: match.score,
      confidence: match.confidence,
      source:
        "BALLDONTLIE advanced passing",
    };
  }

  return {
    score:
      player.depth === 1
        ? 52
        : player.depth === 2
          ? 40
          : 34,

    confidence: 0.35,
    source: "depth-chart baseline",
  };
}

function normalizePlayer(player) {
  const position = canonicalPosition(player.depth_chart_position || player.position);
  const availability = normalizeAvailability({
    injuryStatus: player.injury_status,
    rosterStatus: player.status,
  });
  const injuryLabel = availability.status;
  const injuryProbability = availability.absenceProbability ?? 0;

  return {
    id: player.id,
    gsisId: player.gsis_id || null,

    name:
      player.full_name ||
      [player.first_name, player.last_name]
        .filter(Boolean)
        .join(" ") ||
      "Unknown player",

    team: normalizeTeam(player.team),
    position,
    depthPosition: position,

    depth: nullableNumber(
      player.depth_chart_order
    ),

    rosterStatus: player.status || "Unknown",
    rosterEligible: availability.statusKnown,
    injuryLabel,
    injuryProbability,
    availability: availability.statusKnown ? 1 - injuryProbability : null,
    availableForGame: availability.statusKnown && availability.propEligible,
    statusKnown: availability.statusKnown,
  };
}

function qbSummary(player, rating) {
  return {
    name: player.name,
    status: player.injuryLabel,
    rosterStatus: player.rosterStatus,
    depth: player.depth,
    availableForGame:
      player.availableForGame,
    rating: round(rating.score),
    ratingConfidence: round(
      rating.confidence
    ),
    ratingSource: rating.source,
  };
}

function normalizeTeam(code) {
  const value = String(code || "")
    .trim()
    .toUpperCase();

  return TEAM_ALIASES[value] || value;
}

function normalizeName(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z0-9]/g, "");
}

function number(value, fallback = 0) {
  const result = Number(value);

  return Number.isFinite(result)
    ? result
    : fallback;
}

function nullableNumber(value) {
  const result = Number(value);

  return value == null ||
    !Number.isFinite(result)
    ? null
    : result;
}

function clamp(value, min, max) {
  return Math.min(
    max,
    Math.max(min, value)
  );
}

function round(value) {
  return (
    Math.round(value * 1000) / 1000
  );
}

async function readJson(response) {
  const text = await response.text();

  try {
    return text
      ? JSON.parse(text)
      : {};
  } catch {
    return {
      error:
        text ||
        "Invalid upstream response",
    };
  }
}
import process from "node:process";
