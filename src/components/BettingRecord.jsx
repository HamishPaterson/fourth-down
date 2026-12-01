import { useEffect, useMemo, useState } from "react";
import { apiFetch as fetch } from "../services/supabaseAuth.js";
import { formatAustralianOdds } from "../services/oddsDisplay.js";

// Every Best Bet shown before kickoff and every locked Weekly Multi, graded at the saved
// price with a flat 1-unit stake. Nothing is left out to flatter the record.

const units = (value) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)} units`;
const percent = (value) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value * 100).toFixed(1)}%`;
const RESULT_LABELS = { won: "Won", lost: "Lost", push: "Push", pending: "To play", "not graded": "Not graded" };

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

function recordText(totals) {
  return `${totals.won}–${totals.lost}${totals.push ? `–${totals.push}` : ""}`;
}

function betLabel(bet) {
  return bet.family === "spread" && bet.line !== null && !String(bet.selection).includes(String(Math.abs(bet.line)))
    ? `${bet.selection} ${bet.line > 0 ? "+" : ""}${bet.line}` : bet.selection;
}

export default function BettingRecord({ week = "all", season = 2026, initialRecord = null }) {
  const [record, setRecord] = useState(initialRecord);
  const [error, setError] = useState("");
  const [showBets, setShowBets] = useState(false);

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
    for (const bet of bets) groups.set(bet.family, [...(groups.get(bet.family) || []), bet]);
    const labels = Object.fromEntries((record?.bestBets?.byMarket || []).map((entry) => [entry.family, entry.label]));
    return [...groups.entries()].map(([family, rows]) => ({ family, label: labels[family] || family, ...summariseBets(rows) }));
  }, [bets, record]);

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
          <div><small>Best Bets</small><strong>{recordText(totals)}</strong><span>{totals.staked} graded{totals.pending ? ` · ${totals.pending} to play` : ""}</span></div>
          <div className={totals.profit >= 0 ? "is-up" : "is-down"}><small>Profit at 1 unit a bet</small><strong>{units(totals.profit)}</strong>
            <span>{totals.returnPerBet !== null ? `${percent(totals.returnPerBet)} per bet` : "Nothing graded yet"}</span></div>
          <div><small>Weekly Multi</small><strong>{multis.filter((m) => m.result === "won").length}–{multis.filter((m) => m.result === "lost").length}</strong>
            <span>{units(multis.reduce((sum, m) => sum + (m.profit ?? 0), 0))}</span></div>
          {totals.closeCompared > 0 && (
            <div><small>Beat the closing price</small><strong>{totals.closeBeaten} of {totals.closeCompared}</strong>
              <span>{Math.round((totals.closeBeaten / totals.closeCompared) * 100)}% of bets</span></div>
          )}
        </div>

        <div className="team-statistics-table prediction-table betting-record-markets">
          <div className="team-statistics-row team-statistics-header"><strong>Market</strong><span>Record</span><strong>Profit</strong></div>
          {byMarket.map((entry) => (
            <div className="team-statistics-row matchup-stat-row" key={entry.family}>
              <strong>{entry.label}</strong>
              <span>{entry.staked ? recordText(entry) : `${entry.bets} not graded`}</span>
              <strong>{entry.staked ? units(entry.profit) : "—"}</strong>
            </div>
          ))}
        </div>
      </>}

      {multis.length > 0 && <>
        <h4>Weekly Multi</h4>
        <ul className="betting-record-multis">
          {multis.map((multi) => (
            <li key={multi.week}>
              <div className="betting-record-multi-head">
                <strong>Week {multi.week}</strong>
                <span>{multi.price ? formatAustralianOdds(multi.price) : "—"}</span>
                <span className={`betting-record-result is-${multi.result.replace(" ", "-")}`}>{RESULT_LABELS[multi.result]}</span>
              </div>
              <p>{multi.legs.map((leg) => `${leg.selection} (${RESULT_LABELS[leg.result].toLowerCase()})`).join(" · ")}</p>
            </li>
          ))}
        </ul>
      </>}

      {bets.length > 0 && (
        <button type="button" className="betting-record-toggle" onClick={() => setShowBets((open) => !open)}>
          {showBets ? "Hide" : "Show"} all {bets.length} bets
        </button>
      )}
      {showBets && (
        <div className="team-statistics-table prediction-table betting-record-bets">
          <div className="team-statistics-row team-statistics-header"><strong>Bet</strong><span>Price</span><strong>Result</strong></div>
          {bets.map((bet, index) => (
            <div className="team-statistics-row matchup-stat-row" key={`${bet.week}-${bet.awayCode}-${bet.selection}-${index}`}>
              <strong>
                {betLabel(bet)} <small>{bet.market} · Wk {bet.week} · {bet.awayCode} at {bet.homeCode}{bet.finalScore ? ` (${bet.finalScore})` : ""}{bet.closing ? (bet.closing.beat ? " · beat the close" : " · missed the close") : ""}</small>
              </strong>
              <span>{bet.decimalOdds ? formatAustralianOdds(bet.decimalOdds) : "—"}</span>
              <strong className={`betting-record-result is-${bet.result.replace(" ", "-")}`}>
                {RESULT_LABELS[bet.result]}{bet.profit !== null && bet.result !== "push" ? ` ${units(bet.profit)}` : ""}
              </strong>
            </div>
          ))}
        </div>
      )}

      <p className="matchup-breakdown-key">
        Every Best Bet shown before kickoff is counted, at the price we showed, with the same 1-unit stake. Nothing is
        removed after the result. A Multi pays only if every leg wins (a pushed leg drops out). Prices come from US
        bookmakers, so the price you can get in Australia may differ. Player props are graded on the
        player's full-game stats; if the player doesn't play, the bet counts as a push (no action), as bookmakers void it.
        {totals.closeCompared > 0 && " Beating the closing price means our price (or line) was better than the middle bookmaker price just before kickoff, a sign the bet was good value whatever the result."}
      </p>
    </div>
  );
}
