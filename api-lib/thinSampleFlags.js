// Thin-sample check (owner, 2026-12-09): flags any pick that leans on an input measured on very
// little data, so it is looked at before the picks go out. It only reports; it never changes a pick.
//
// Colts at Eagles, Week 14 2026: Anthony Richardson's 33 dropbacks were worth +4.09 points and
// flipped the pick to the Colts. Inputs checked, from the saved prediction payload:
//   - quarterback change: the new starter's own play trusted under 50% (under 200 dropbacks)
//   - QBR from a single week (no season QBR yet)
//   - the 2026 stadium effect, from fewer than 8 games at the venue or for the visitor, when the
//     external factors flipped the winner
// A flag is raised when removing the input would change the pick, or when it moves the margin by
// at least FLAG_POINTS on its own.

import PLAYER_RATINGS from "../data/player-ratings-2026.js";

export const FLAG_POINTS = 3;
const VENUE_MIN_GAMES = 8;
const QB_MIN_TRUST = 0.5;

const finite = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
const signedPoints = (text) => finite(/([+-]?\d+(?:\.\d+)?) model points/.exec(text)?.[1]);

function teams(snapshot) {
  return { away: snapshot.awayCode, home: snapshot.homeCode };
}

// Home-positive margin, as saved (positive = home team wins).
function homeMargin(payload) {
  const margin = finite(payload?.continuousMargin);
  return margin === null ? null : margin;
}

function flipsPick(margin, homeContribution) {
  if (margin === null || homeContribution === null || margin === 0) return false;
  return Math.sign(margin - homeContribution) !== Math.sign(margin) && margin - homeContribution !== 0;
}

export function thinSampleFlags(snapshot, { ratings = PLAYER_RATINGS } = {}) {
  const payload = snapshot?.predictionPayload;
  if (!payload) return [];
  const { away, home } = teams(snapshot);
  const margin = homeMargin(payload);
  const pick = margin === null ? null : margin >= 0 ? home : away;
  const flags = [];
  const add = (input, detail, homeContribution) => {
    const flips = flipsPick(margin, homeContribution);
    if (!flips && Math.abs(homeContribution) < FLAG_POINTS) return;
    flags.push({
      game: `${away} at ${home}`, pick, input, detail,
      points: Math.round(homeContribution * 100) / 100,
      flipsPick: flips,
    });
  };

  // Quarterback reasons are written per side, away first (buildQuarterbackLayer). The layer's own
  // points are the net of both sides after blending and scaling, so each side's reason points are
  // scaled to match it.
  const layer = payload.modelLayers?.quarterback;
  const qbReasons = (layer?.reasons || []).filter((reason) => /^(Quarterback change|ESPN QBR):/.test(reason));
  const sides = qbReasons.map((reason) => sideOf(reason, qbReasons, snapshot, ratings));
  const reasonNet = qbReasons.reduce((sum, reason, index) => {
    const points = signedPoints(reason) ?? 0;
    return sides[index] === "home" ? sum + points : sides[index] === "away" ? sum - points : sum;
  }, 0);
  const layerNet = (finite(payload.marginScale) || 1) * ((finite(layer?.homePoints) ?? 0) - (finite(layer?.awayPoints) ?? 0));
  const scale = reasonNet && layerNet && Math.sign(reasonNet) === Math.sign(layerNet) ? layerNet / reasonNet : 1;
  for (const [index, reason] of qbReasons.entries()) {
    const side = sides[index];
    if (!side) continue;
    const points = signedPoints(reason);
    if (points === null) continue;
    const homeContribution = (side === "home" ? points : -points) * scale;
    const trusted = /on (\d+) dropbacks, trusted (\d+)%/.exec(reason);
    if (/^Quarterback change:/.test(reason) && trusted && Number(trusted[2]) / 100 < QB_MIN_TRUST) {
      add("New starting quarterback", `${reason.replace(/^Quarterback change: /, "")} (${side === "home" ? home : away})`, homeContribution);
    }
    if (/^ESPN QBR: .* season N\/A, Week \d+ \d/.test(reason)) {
      add("One week of QBR", `${reason.replace(/^ESPN QBR: /, "")} (${side === "home" ? home : away})`, homeContribution);
    }
  }

  const external = payload.externalFactors2026;
  const venue = external?.venue;
  // Only predictions saved before the team venue effect was dropped (2026-12-16) can lean on it.
  if (external?.active && venue && venue.source !== "fixed-venue-edge" && Math.min(finite(venue.homeN) ?? 0, finite(venue.awayN) ?? 0) < VENUE_MIN_GAMES) {
    const adjustment = finite(external.totalExternalAdjustment) ?? 0;
    const base = finite(external.baseModelMargin);
    const flipped = external.winnerFlippedByExternal === true ||
      (base !== null && margin !== null && base !== 0 && Math.sign(base) !== Math.sign(margin));
    if (flipped) {
      flags.push({
        game: `${away} at ${home}`, pick, input: "Stadium effect",
        detail: `2026 venue effect ${finite(venue.homePoints)?.toFixed(2)} points from ${venue.homeN} home and ${venue.awayN} visitor games; ` +
          `external factors moved the margin ${adjustment >= 0 ? "+" : ""}${adjustment.toFixed(2)} and changed the pick`,
        points: Math.round(adjustment * 100) / 100, flipsPick: true,
      });
    }
  }
  return flags;
}

// Each quarterback reason belongs to one side. The layer lists the away side's reasons first; a
// side with a quarterback change has one reason, otherwise one QBR reason. Names decide when they can.
const nameKey = (name) => String(name || "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "").replace(/[^a-z]/g, "");

function sideOf(reason, reasons, snapshot, ratings) {
  const named = (side) => {
    const player = snapshot.personnelViews?.[side]?.quarterback?.player;
    return player?.name || player?.fullName || null;
  };
  // A quarterback change names the starter first: "Quarterback change: X starts instead of Y".
  const subject = /^Quarterback change: (.+?) starts instead of/.exec(reason)?.[1] || /^ESPN QBR: (.+?) season /.exec(reason)?.[1];
  for (const side of ["away", "home"]) {
    const name = named(side);
    if (name && subject && (subject.includes(name) || name.includes(subject))) return side;
  }
  // Otherwise the team whose rated quarterbacks include him.
  const code = { away: snapshot.awayCode, home: snapshot.homeCode };
  const rated = ["away", "home"].filter((side) => subject && (ratings?.teams?.[code[side]]?.qb || [])
    .some((player) => nameKey(player.name) && nameKey(player.name) === nameKey(subject)));
  if (rated.length === 1) return rated[0];
  if (reasons.length === 2) return reasons.indexOf(reason) === 0 ? "away" : "home";
  return null;
}

export function formatThinSampleFlags(flags) {
  if (!flags.length) return "No pick leans on a thin-sample input.";
  return flags.map((flag) => `${flag.game} (pick ${flag.pick}): ${flag.input}, ${flag.points >= 0 ? "+" : ""}${flag.points} points to the home margin` +
    `${flag.flipsPick ? ", changes the pick" : ""}. ${flag.detail}`).join("\n");
}
