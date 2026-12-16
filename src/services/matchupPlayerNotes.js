import { teamNickname } from "./teamAccent.js";

// "Players to watch" for the Matchup breakdown: each team's quarterback, top receivers and
// lead back, described from their real per-game numbers (nflverse play-by-play before the
// week's cutoff). Players the saved team news lists as unavailable are left out and named
// separately; nothing here is estimated or invented.

const finite = (value) => typeof value === "number" && Number.isFinite(value);
const one = (value) => (Math.round(value * 10) / 10).toFixed(1).replace(/\.0$/, "");
const whole = (value) => String(Math.round(value));
const share = (value) => `${Math.round(value * 100)}%`;
const plural = (count, word) => count === 0 ? `no ${word}s` : `${count} ${word}${count === 1 ? "" : "s"}`;
const lastName = (name) => String(name || "").split(" ").slice(1).join(" ") || name;

const MIN_GAMES = 3;

function personnelFor(view, player) {
  const id = String(player.gsisId || player.playerId || "");
  return (view?.players || []).find((entry) =>
    id && (String(entry.gsisId || "") === id || String(entry.canonicalId || "") === id)) || null;
}

function availability(view, player) {
  const record = personnelFor(view, player);
  if (!record) return { available: true, status: null };
  if (record.projectedAvailable === false) return { available: false, status: record.status || "Out" };
  return { available: true, status: record.status === "Questionable" || record.status === "Doubtful" ? record.status : null };
}

const signedEpa = (value) => Math.abs(value) < .005 ? "0.00" : `${value > 0 ? "+" : "−"}${Math.abs(value).toFixed(2)}`;
const pctOne = (value) => `${(value * 100).toFixed(1)}%`;
function ordinal(rank) {
  const tail = rank % 100 >= 11 && rank % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[rank % 10] || "th");
  return `${rank}${tail}`;
}
// Tiers by league rank: top quarter is a tough test, bottom quarter a soft spot.
const tough = (entry) => entry && entry.rank <= Math.ceil(entry.of / 4);
const soft = (entry) => entry && entry.rank > entry.of - Math.ceil(entry.of / 4);
const rankText = (entry) => `${ordinal(entry.rank)} of ${entry.of}`;

// How the quarterback's numbers meet the defence across the field.
function quarterbackMatchup(player, opp, ranks) {
  const pass = ranks?.passEpaAllowed, pressure = ranks?.pressureRate, picks = ranks?.interceptionRate;
  if (!pass) return null;
  const last = lastName(player.playerName), p = player.passing;
  const parts = [];
  if (soft(pass)) {
    parts.push(`A good spot for ${last}: the ${opp} pass defence ranks ${rankText(pass)}, allowing ${signedEpa(pass.value)} EPA per dropback.`);
  } else if (tough(pass)) {
    parts.push(`A tough test for ${last}: the ${opp} pass defence ranks ${rankText(pass)}, allowing just ${signedEpa(pass.value)} EPA per dropback.`);
  } else {
    parts.push(`The ${opp} pass defence sits in the middle of the league (${rankText(pass)}, ${signedEpa(pass.value)} EPA per dropback).`);
  }
  if (tough(pressure) && finite(p.sackRate) && p.sackRate >= .065) {
    parts.push(`Their pass rush (pressure on ${pctOne(pressure.value)} of dropbacks, ${ordinal(pressure.rank)}) is a worry for a quarterback sacked this often.`);
  } else if (soft(pressure)) {
    parts.push(`${last} should have time: the ${opp} get pressure on only ${pctOne(pressure.value)} of dropbacks (${ordinal(pressure.rank)}).`);
  } else if (tough(picks) && finite(p.interceptions) && p.interceptions >= 7) {
    parts.push(`Ball security matters: the ${opp} intercept ${pctOne(picks.value)} of passes (${ordinal(picks.rank)}).`);
  }
  return parts.join(" ");
}

function receiverMatchup(player, opp, ranks) {
  const pass = ranks?.passEpaAllowed, big = ranks?.explosiveRateAllowed;
  if (!pass) return null;
  const last = lastName(player.playerName), r = player.receiving;
  if (soft(big) && finite(r.yardsPerReception) && r.yardsPerReception >= 12) {
    return `The ${opp} give up big plays on ${pctOne(big.value)} of snaps (${rankText(big)}), which suits a receiver averaging ${one(r.yardsPerReception)} yards a catch.`;
  }
  if (soft(pass)) return `${last} draws a ${opp} pass defence that ranks ${rankText(pass)}.`;
  if (tough(pass)) return `Yards will be harder to find against the ${opp} pass defence, ${rankText(pass)} in the league.`;
  if (tough(big)) return `The ${opp} rarely allow big plays (${pctOne(big.value)} of snaps, ${ordinal(big.rank)}), so expect ${last} to work underneath.`;
  return `${last} faces a ${opp} pass defence ranked ${rankText(pass)}, close to league average.`;
}

function rusherMatchup(player, opp, ranks) {
  const run = ranks?.rushEpaAllowed;
  if (!run) return null;
  const last = lastName(player.playerName);
  if (soft(run)) return `A favourable matchup for ${last}: the ${opp} run defence ranks ${rankText(run)}, allowing ${signedEpa(run.value)} EPA per carry.`;
  if (tough(run)) return `A tough day on the ground is likely: the ${opp} run defence ranks ${rankText(run)}, allowing ${signedEpa(run.value)} EPA per carry.`;
  return `The ${opp} run defence is middle of the pack (${rankText(run)}, ${signedEpa(run.value)} EPA per carry).`;
}

function quarterbackNote(player) {
  const p = player.passing;
  // Only an expected starter can have this few games; a per-game average would mislead.
  const opening = player.games < MIN_GAMES
    ? `is expected to start, with only ${plural(player.games, "game")} played this season: ${whole(p.yards)} yards`
    : `has thrown for ${whole(p.yardsPerGame)} yards a game`;
  const parts = [`${player.playerName} ${opening}, completing ${share(p.completionRate)} of passes with ${plural(p.touchdowns, "touchdown")} and ${plural(p.interceptions, "interception")}.`];
  if (finite(p.sackRate)) parts.push(`${lastName(player.playerName)} has been sacked on ${(p.sackRate * 100).toFixed(1)}% of dropbacks.`);
  return parts.join(" ");
}

function receiverNote(player, nick) {
  const r = player.receiving;
  const line = `${one(r.receptionsPerGame)} catches for ${whole(r.yardsPerGame)} yards a game on ${one(r.targetsPerGame)} targets, with ${plural(r.touchdowns, "touchdown")}`;
  let text;
  if (r.yardsPerGame >= 85) {
    text = `${player.playerName} has been one of the league’s most productive receivers: ${line}. ${lastName(player.playerName)} draws ${share(r.targetShare)} of the ${nick}’ targets`;
  } else if (finite(r.targetShare) && r.targetShare >= .22) {
    text = `${player.playerName} is the ${nick}’ go-to target, drawing ${share(r.targetShare)} of their looks: ${line}`;
  } else {
    text = `${player.playerName} averages ${line}`;
  }
  if (finite(r.redZoneTargetShare) && r.redZoneTargetShare >= .25 && r.redZoneTargets >= 3) {
    text += `, and gets ${share(r.redZoneTargetShare)} of their red-zone targets`;
  }
  return `${text}.`;
}

function rusherNote(player, nick) {
  const r = player.rushing;
  let text = `${player.playerName} carries ${one(r.attemptsPerGame)} times a game for ${whole(r.yardsPerGame)} yards (${r.yardsPerCarry.toFixed(1)} a carry) with ${plural(r.touchdowns, "rushing touchdown")}`;
  if (finite(r.carryShare) && r.carryShare >= .3) text += `, handling ${share(r.carryShare)} of the ${nick}’ carries`;
  text += ".";
  if (finite(player.receiving?.yardsPerGame) && player.receiving.yardsPerGame >= 15) {
    text += ` ${lastName(player.playerName)} adds ${whole(player.receiving.yardsPerGame)} receiving yards a game.`;
  }
  return text;
}

function teamNotes(metrics, view, code, opponentCode, opponentRanks) {
  const nick = teamNickname(code) || code;
  const opp = teamNickname(opponentCode) || opponentCode;
  // Only roster-matched records: older snapshots infer positions from plays (a receiver who
  // threw once became a "QB") and carry short play-by-play names.
  const matched = Object.values(metrics?.players || {}).filter((player) => player && player.positionSource && finite(player.games));
  const players = matched.filter((player) => player.games >= MIN_GAMES);
  const unavailable = [];
  const pick = (candidates) => {
    for (const player of candidates) {
      const state = availability(view, player);
      if (!state.available) { unavailable.push({ name: player.playerName, status: state.status }); continue; }
      return { player, status: state.status };
    }
    return null;
  };
  const by = (key, field) => (a, b) => (b[key]?.[field] || 0) - (a[key]?.[field] || 0);

  const notes = [];
  const passers = players.filter((p) => p.position === "QB" && p.passing?.attempts > 0).sort(by("passing", "yardsPerGame"));
  // The quarterback is the one the prediction has starting, however few games he has played.
  // Without saved team news, it's the available one with the most passing yards a game.
  const starter = view?.quarterback?.resolved ? view.quarterback.player : null;
  const starterMetrics = starter && matched.find((p) => personnelFor({ players: [starter] }, p) && p.passing?.attempts > 0);
  let qb = null;
  if (!starter) qb = pick(passers);
  else {
    if (starterMetrics) qb = { player: starterMetrics, status: availability(view, starterMetrics).status };
    // The man he replaces is named with the others not expected to play.
    const busiest = passers.filter((p) => p !== starterMetrics).sort(by("passing", "attempts"))[0];
    if (busiest && busiest.passing.attempts > (starterMetrics?.passing.attempts || 0)) {
      const state = availability(view, busiest);
      if (!state.available) unavailable.push({ name: busiest.playerName, status: state.status });
    }
  }
  if (starter?.name && !qb) {
    notes.push({ role: "QB", player: { playerName: starter.name }, status: null,
      text: `${starter.name} is expected to start, with no passing numbers yet this season.`, matchup: null });
  }
  if (qb && finite(qb.player.passing.yardsPerGame)) {
    notes.push({ role: "QB", ...qb, text: quarterbackNote(qb.player), matchup: quarterbackMatchup(qb.player, opp, opponentRanks) });
  }
  const receivers = players.filter((p) => ["WR", "TE"].includes(p.position) && p.receiving?.yardsPerGame >= 25)
    .sort(by("receiving", "yardsPerGame"));
  for (let count = 0; count < 2; count += 1) {
    const choice = pick(receivers.filter((p) => !notes.some((note) => note.player === p)));
    if (!choice) break;
    const line = receiverMatchup(choice.player, opp, opponentRanks);
    // The second receiver often meets the same defence line; say it once.
    const repeat = line && notes.some((note) => note.matchup && note.matchup.replace(/[^ ]+ (yards a catch|to work underneath|faces|draws)/, "") === line.replace(/[^ ]+ (yards a catch|to work underneath|faces|draws)/, ""));
    notes.push({ role: choice.player.position, ...choice, text: receiverNote(choice.player, nick), matchup: repeat ? null : line });
  }
  const back = pick(players.filter((p) => p.position === "RB" && p.rushing?.yardsPerGame >= 25).sort(by("rushing", "yardsPerGame")));
  if (back) notes.push({ role: "RB", ...back, text: rusherNote(back.player, nick), matchup: rusherMatchup(back.player, opp, opponentRanks) });

  return {
    code, nick,
    notes: notes.map(({ role, player, status, text, matchup }) => ({ role, name: player.playerName, status, text, matchup: matchup || null })),
    unavailable: [...new Map(unavailable.map((entry) => [entry.name, entry])).values()],
  };
}

// defenceRanks: { teams: { CODE: { ranks } } } from /api/nfl/play-by-play?view=defence-ranks (optional).
export function buildMatchupPlayerNotes({ prediction, playerMetrics, personnelViews, defenceRanks } = {}) {
  if (!prediction || !playerMetrics?.available) return null;
  const teams = ["away", "home"].map((side) => {
    const code = prediction[side]?.code;
    const metrics = playerMetrics[side];
    if (!code || !metrics || metrics.team !== code) return null;
    const opponentCode = prediction[side === "away" ? "home" : "away"]?.code;
    const opponentRanks = defenceRanks?.available !== false ? defenceRanks?.teams?.[opponentCode]?.ranks : null;
    return teamNotes(metrics, personnelViews?.[side], code, opponentCode, opponentRanks);
  }).filter((team) => team && team.notes.length);
  return teams.length ? teams : null;
}
