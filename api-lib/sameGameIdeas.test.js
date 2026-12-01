import assert from "node:assert/strict";
import { test } from "node:test";
import { sameGameIdea } from "../src/services/sameGameIdeas.js";

const bet = (category, market, selection, extra = {}) => ({ category, market, selection, decimalOdds: 1.9, price: -110,
  modelProbability: .6, edge: .1, expectedValue: .1, ...extra });
const game = { pick: "DEN", awayCode: "SEA", homeCode: "DEN" };

test("legs follow the pick: the picked team's bet, its players' Overs, the other side's rushing Unders", () => {
  const idea = sameGameIdea({ candidates: [
    bet("Game", "Moneyline", "DEN", { teamCode: "DEN", modelProbability: .65 }),
    bet("Game", "Moneyline", "SEA", { teamCode: "SEA" }),
    bet("Player", "Rushing yards", "J. Back Over 70.5 rushing yards", { playerTeam: "DEN", personnelId: "a", modelProbability: .62 }),
    bet("Player", "Receptions", "J. Back Over 3.5 receptions", { playerTeam: "DEN", personnelId: "a", modelProbability: .61 }),
    bet("Player", "Rushing yards", "K. Walker Under 60.5 rushing yards", { playerTeam: "SEA", personnelId: "b" }),
    bet("Player", "Receiving yards", "SEA Wideout Over 50.5 receiving yards", { playerTeam: "SEA", personnelId: "c" }),
  ] }, game);
  assert.deepEqual(idea.legs.map((leg) => leg.selection), ["DEN", "J. Back Over 70.5 rushing yards", "K. Walker Under 60.5 rushing yards"]);
});

test("no idea without two fitting, qualifying legs; a total that disagrees keeps props out", () => {
  assert.equal(sameGameIdea({ candidates: [bet("Game", "Moneyline", "DEN", { teamCode: "DEN" })] }, game), null);
  assert.equal(sameGameIdea({ candidates: [bet("Game", "Moneyline", "DEN", { teamCode: "DEN" }),
    bet("Player", "Rushing yards", "J. Back Over 70.5 rushing yards", { playerTeam: "DEN", edge: .01 })] }, game), null);
  const idea = sameGameIdea({ candidates: [bet("Game", "Moneyline", "DEN", { teamCode: "DEN" }),
    bet("Game", "Game total", "Under 44.5"),
    bet("Player", "Rushing yards", "J. Back Over 70.5 rushing yards", { playerTeam: "DEN", personnelId: "a" })] }, game);
  assert.deepEqual(idea.legs.map((leg) => leg.selection), ["DEN", "Under 44.5"]);
  assert.equal(sameGameIdea({ candidates: [] }, { pick: "NYJ", awayCode: "SEA", homeCode: "DEN" }), null);
});
