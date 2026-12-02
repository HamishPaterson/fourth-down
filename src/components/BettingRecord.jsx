import { useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { apiFetch as fetch } from "../services/supabaseAuth.js";
import { STAKE, upDown } from "../services/betMoney.js";

// How often Fourth Down's Best Bets and Weekly Multis come in, overall and by market. Every Best Bet
// shown before kickoff is counted; nothing is left out to flatter the record. Individual bets aren't
// listed: Fourth Down is a tipping site, not a betting platform.
const MARKET_GROUPS = [
  ["moneyline", "Head to head", ["moneyline"]],
  ["spread", "Line (spread)", ["spread"]],
  ["total", "Total points", ["total"]],
  ["props", "Player props", ["passing-props", "rushing-props", "receiving-props"]],
];

// Share of settled bets that won (pushes left out), e.g. "74%".
export function hitRate(totals) {
  const settled = totals.won + totals.lost;
  return settled ? `${Math.round((totals.won / settled) * 100)}%` : null;
}

const RESULT_LABELS = { won: "Won", lost: "Lost", push: "Refunded", pending: "To play", "not graded": "Not graded" };

// "SEA -3.5" for a line bet whose selection doesn't already carry the number.
function betLabel(bet) {
  return bet.family === "spread" && bet.line !== null && bet.line !== undefined && !String(bet.selection).includes(String(Math.abs(bet.line)))
    ? `${bet.selection} ${bet.line > 0 ? "+" : ""}${bet.line}` : bet.selection;
}

export function summariseBets(bets) {
  const totals = { bets: 0, won: 0, lost: 0, push: 0, pending: 0, notGraded: 0, staked: 0, profit: 0, closeCompared: 0, closeBeaten: 0 };
  for (const bet of bets) {
    totals.bets += 1;
    if (bet.closing) { totals.closeCompared += 1; if (bet.closing.beat) totals.closeBeaten += 1; }
    if (bet.result === "won") totals.won += 1;
    else if (bet.result === "lost") totals.lost += 1;
    else if (bet.result === "push") totals.push += 1;
    else if (bet.result === "pending") totals.pending += 1;
    else totals.notGraded += 1;
    if (bet.profit !== null && bet.result !== "push") { totals.staked += 1; totals.profit += bet.profit; }
  }
  return { ...totals, returnPerBet: totals.staked ? totals.profit / totals.staked : null };
}

export default function BettingRecord({ week = "all", season = 2026, initialRecord = null }) {
  const [record, setRecord] = useState(initialRecord);
  const [error, setError] = useState("");
  const [openMarket, setOpenMarket] = useState(null);

  useEffect(() => {
    if (initialRecord) return undefined;
    const controller = new AbortController();
    fetch(`/api/nfl/game-stats?action=track-record&season=${season}`, { signal: controller.signal })
      .then((response) => response.ok ? response.json() : Promise.reject(new Error("unavailable")))
      .then((body) => { setRecord(body); setError(""); })
      .catch((reason) => { if (reason?.name !== "AbortError") setError("The betting record couldn't be loaded right now."); });
    return () => controller.abort();
  }, [season, initialRecord]);

  const bets = useMemo(() => (record?.bestBets?.bets || []).filter((bet) => week === "all" || bet.week === Number(week)), [record, week]);
  const multis = useMemo(() => (record?.multi?.multis || []).filter((multi) => week === "all" || multi.week === Number(week)), [record, week]);
  const totals = summariseBets(bets);
  const byMarket = useMemo(() => {
    const groups = new Map();
    for (const bet of bets) {
      const group = MARKET_GROUPS.find(([, , families]) => families.includes(bet.family))?.[0] || bet.family;
      groups.set(group, [...(groups.get(group) || []), bet]);
    }
    const order = MARKET_GROUPS.map(([id]) => id);
    return [...groups.entries()]
      .map(([id, rows]) => ({ id, label: MARKET_GROUPS.find(([key]) => key === id)?.[1] || rows[0]?.market || id, rows, ...summariseBets(rows) }))
      .sort((a, b) => (order.indexOf(a.id) + 99) % 99 - (order.indexOf(b.id) + 99) % 99);
  }, [bets]);

  if (error) return <div className="card betting-record"><p className="note">{error}</p></div>;
  if (!record) return <div className="card betting-record"><p className="note">Loading the betting record…</p></div>;

  return (
    <div className="card betting-record">
      <div className="team-statistics-heading">
        <div>
          <span className="eyebrow">BETTING RECORD</span>
          <h3>Every Best Bet and Multi, win or lose</h3>
        </div>
      </div>

      {totals.bets === 0 ? <p>No Best Bets were shown before kickoff {week === "all" ? "this season" : `in Week ${week}`}.</p> : <>
        <div className="betting-record-tiles">
          <div className="betting-record-money">
            <small>Best Bets that came in</small>
            <strong>{hitRate(totals) ?? "–"}</strong>
            <span>{totals.won} of {totals.won + totals.lost} settled{totals.pending ? ` · ${totals.pending} still to play` : ""}</span>
          </div>
          {multis.length > 0 && (
            <div><small>Weekly Multi</small>
              <strong>{multis.filter((m) => m.result === "won").length} of {multis.filter((m) => m.result === "won" || m.result === "lost").length}</strong>
              <span>came in (every leg must win)</span></div>
          )}
          {totals.closeCompared > 0 && (
            <div><small>Beat the closing price</small><strong>{Math.round((totals.closeBeaten / totals.closeCompared) * 100)}%</strong>
              <span>of bets got a better price than at kickoff</span></div>
          )}
        </div>

        <h4>By market</h4>
        <ul className="betting-record-list betting-record-markets">
          {byMarket.map((entry) => (
            <li key={entry.id} className={openMarket === entry.id ? "is-open" : ""}>
              <button type="button" className="betting-record-market" aria-expanded={openMarket === entry.id}
                onClick={() => setOpenMarket((current) => (current === entry.id ? null : entry.id))}>
                <span className="betting-record-name">{entry.label}
                  <small>{entry.won + entry.lost ? `${entry.won} of ${entry.won + entry.lost}` : "None settled"}{entry.pending ? ` · ${entry.pending} to play` : ""}</small>
                </span>
                <span className="betting-record-meter" aria-hidden="true"><i style={{ width: `${entry.won + entry.lost ? (entry.won / (entry.won + entry.lost)) * 100 : 0}%` }} /></span>
                <strong>{hitRate(entry) ?? "–"}</strong>
                <ChevronDown size={18} aria-hidden="true" className="betting-record-chevron" />
              </button>
              {openMarket === entry.id && (
                <ul className="betting-record-tips">
                  {[...entry.rows].sort((a, b) => b.week - a.week || Date.parse(b.kickoff) - Date.parse(a.kickoff)).map((bet, index) => (
                    <li key={`${bet.week}-${bet.awayCode}-${bet.selection}-${index}`}>
                      <span>
                        {betLabel(bet)}
                        <small>Wk {bet.week} · {bet.awayCode} at {bet.homeCode}{bet.finalScore ? ` · ${bet.finalScore}` : ""}{entry.id === "props" && bet.market ? ` · ${bet.market}` : ""}</small>
                      </span>
                      <strong className={`betting-record-result is-${String(bet.result).replace(" ", "-")}`}>{RESULT_LABELS[bet.result] || bet.result}</strong>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
        {totals.staked > 0 && (
          <p className="betting-record-money-note">
            Coming in isn't the same as making money: favourites pay less. At ${STAKE} a bet, the Best Bets are {upDown(totals.profit).toLowerCase()}
            {multis.some((m) => m.result === "won" || m.result === "lost") ? ` and the Weekly Multi is ${upDown(multis.reduce((sum, m) => sum + (m.profit ?? 0), 0)).toLowerCase()}` : ""}.
          </p>
        )}
      </>}

      <p className="matchup-breakdown-key">
        Every Best Bet shown before kickoff is counted at the price we showed, and nothing is removed after the result.
        Pushes (where the bet is refunded) aren't counted either way. A Multi comes in only if every leg wins. Player props
        are graded on the player's full-game stats; if the player doesn't play, the bet is refunded, as bookmakers do.
        {totals.closeCompared > 0 && " Beating the closing price means our price was better than the bookmakers' price just before kickoff, a sign the tip was good value whatever the result."}
      </p>
    </div>
  );
}
