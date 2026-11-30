// League ranks for a defence (1 = best of the teams with games played), from the same
// point-in-time nflverse team metrics the model reads for that week. Display only: nothing
// here feeds a prediction.

const STATS = {
  passEpaAllowed: { field: "passingEpaAllowedPerPlay", better: "lower" },
  rushEpaAllowed: { field: "rushingEpaAllowedPerPlay", better: "lower" },
  successRateAllowed: { field: "defensiveSuccessRate", better: "lower" },
  explosiveRateAllowed: { field: "explosivePlayRateAllowed", better: "lower" },
  pressureRate: { field: "pressureGeneratedRate", better: "higher" },
  sackRate: { field: "sackRateGenerated", better: "higher" },
  interceptionRate: { field: "defensiveInterceptionRate", better: "higher" },
};

const finite = (value) => typeof value === "number" && Number.isFinite(value);

export function buildDefenceRanks(weekMetrics, codes = []) {
  const teams = Object.values(weekMetrics || {}).filter((team) => team?.team && team.games > 0);
  const result = {};
  for (const code of codes) {
    const own = weekMetrics?.[code];
    if (!own || !(own.games > 0)) { result[code] = null; continue; }
    const ranks = {};
    for (const [key, { field, better }] of Object.entries(STATS)) {
      const value = own[field];
      const pool = teams.map((team) => team[field]).filter(finite);
      if (!finite(value) || pool.length < 2) continue;
      const ahead = pool.filter((other) => better === "lower" ? other < value : other > value).length;
      ranks[key] = { value, rank: ahead + 1, of: pool.length };
    }
    result[code] = { team: code, games: own.games, ranks };
  }
  return result;
}
