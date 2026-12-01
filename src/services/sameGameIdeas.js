// Same-game multi ideas: two or three of a game's qualifying Best Bets that tell the same story.
// No combined price or chance is shown: bookmakers price same-game multis below the product of
// the legs because the legs are linked, and their prices aren't available through our feeds.
//
// The story is Fourth Down's pick for the game:
// - a head-to-head or line bet on the picked team anchors it;
// - Overs for the picked team's players fit (a winning team's offence produces);
// - Unders on the other team's rushing fit (a trailing team runs less);
// - an Over on total points fits Overs from either side, an Under on total points fits Unders.
import { isQualifiedBestBet } from "./bestBetsService.js";

const code = (value) => String(value || "").toUpperCase();
const isOver = (bet) => /\bOver\b/.test(String(bet.selection || ""));
const isUnder = (bet) => /\bUnder\b/.test(String(bet.selection || ""));
const isRushing = (bet) => /rush/i.test(String(bet.market || "")) && !/receiv/i.test(String(bet.market || ""));
const isTeamBet = (bet) => /^(moneyline|spread|head to head|line)/i.test(String(bet.market || ""));
const isTotal = (bet) => /^total/i.test(String(bet.market || "")) || /game total/i.test(String(bet.market || ""));

export function sameGameIdea(bestBets, { pick, awayCode, homeCode } = {}) {
  const picked = code(pick);
  if (!picked || ![code(awayCode), code(homeCode)].includes(picked)) return null;
  const other = picked === code(awayCode) ? code(homeCode) : code(awayCode);
  const bets = (bestBets?.candidates || bestBets?.recommendations || [])
    .filter((bet) => isQualifiedBestBet(bet) && Number(bet.decimalOdds) > 1 && bet.category !== "TD");
  const anchor = bets.filter((bet) => isTeamBet(bet) && code(bet.teamCode) === picked)
    .sort((a, b) => b.modelProbability - a.modelProbability)[0];
  const total = bets.filter(isTotal).sort((a, b) => b.modelProbability - a.modelProbability)[0];
  const fits = (bet) => {
    if (bet.category === "Game") return false;
    const team = code(bet.playerTeam);
    if (team === picked && isOver(bet)) return !total || isOver(total);
    if (team === other && isUnder(bet) && isRushing(bet)) return !total || isUnder(total);
    return false;
  };
  const players = bets.filter(fits).sort((a, b) => b.modelProbability - a.modelProbability);
  // One leg per player: two props on the same player are close to the same bet.
  const seen = new Set(), props = [];
  for (const bet of players) {
    const id = bet.personnelId || bet.playerId || bet.selection;
    if (seen.has(id)) continue;
    seen.add(id);
    props.push(bet);
  }
  // Total points joins only when the props agree with it (checked above), or as the second leg.
  const legs = [anchor, ...props].filter(Boolean).slice(0, 3);
  if (legs.length < 3 && total) legs.push(total);
  const unique = legs;
  if (unique.length < 2) return null;
  return { pick: picked, legs: unique.map((bet) => ({ selection: bet.selection, market: bet.market, decimalOdds: Number(bet.decimalOdds),
    price: bet.price, modelProbability: bet.modelProbability, sportsbook: bet.sportsbook || null, propModel: bet.propModel || null })) };
}
