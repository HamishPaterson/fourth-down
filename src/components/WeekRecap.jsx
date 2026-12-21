import { useEffect, useState } from "react";
import { CheckCircle2, Layers, Scale, Target, TrendingUp, XCircle } from "lucide-react";
import { apiFetch as fetch } from "../services/supabaseAuth.js";
import { summariseBets } from "./BettingRecord.jsx";
import { multiRecapText } from "../services/weekRecap.js";
import { STAKE, upDown } from "../services/betMoney.js";
import { weekPhrase } from "../services/seasonWeeks.js";

// Replaces "At a glance" once every game in the selected week is final: how the week went,
// misses included. Best Bets and the Multi come from the same graded record as Results.
const share = ({ correct, total }) => total ? `${Math.round((correct / total) * 100)}%` : "";

function Tile({ icon, label, value, detail, tone = "" }) {
  return (
    <div className={`card predictions-summary-card week-recap-tile ${tone}`}>
      <span className="predictions-summary-icon">{icon}</span>
      <div>
        <small>{label}</small>
        <strong>{value}</strong>
        {detail && <span className="week-recap-detail">{detail}</span>}
      </div>
    </div>
  );
}

export default function WeekRecap({ recap, week, season = 2026, initialRecord = null }) {
  const [record, setRecord] = useState(initialRecord);
  useEffect(() => {
    if (initialRecord) return undefined;
    const controller = new AbortController();
    setRecord(null);
    fetch(`/api/nfl/game-stats?action=track-record&season=${season}`, { signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((body) => setRecord(body || false))
      .catch((reason) => { if (reason?.name !== "AbortError") setRecord(false); });
    return () => controller.abort();
  }, [season, week, initialRecord]);

  const bets = record ? (record.bestBets?.bets || []).filter((bet) => bet.week === Number(week)) : [];
  const totals = summariseBets(bets);
  const multi = record ? (record.multi?.multis || []).find((entry) => entry.week === Number(week)) : null;
  const { model, bookies, differed, bestCall, worstMiss } = recap;

  return (
    <section className="picks-glance week-recap" aria-label={`How Week ${week} went`}>
      <h2>How {weekPhrase(week)} went</h2>
      <div className="predictions-summary-grid">
        <Tile icon={<Target size={20} />} label="Winners picked" value={`${model.correct}/${model.total}`} detail={share(model)} />
        <Tile icon={<Scale size={20} />} label="Bookies' favourite" value={`${bookies.correct}/${bookies.total}`} detail={share(bookies)} />
        <Tile icon={<CheckCircle2 size={20} />} label="Against the bookies"
          value={differed.total ? `${differed.correct}/${differed.total}` : "–"}
          detail={differed.total ? "picks right when we disagreed" : "We agreed on every game"} />
        {record === null ? <Tile icon={<TrendingUp size={20} />} label="Best Bets" value="…" detail="Loading" />
          : record === false ? <Tile icon={<TrendingUp size={20} />} label="Best Bets" value="–" detail="Couldn't load the record" />
          : <Tile icon={<TrendingUp size={20} />} label="Best Bets"
              value={totals.bets ? `${totals.won}–${totals.lost}${totals.push ? `–${totals.push}` : ""}` : "None"}
              detail={totals.staked ? `${upDown(totals.profit)} at $${STAKE} a bet` : totals.bets ? "Not graded yet" : "None shown this week"}
              tone={totals.staked ? (totals.profit >= 0 ? "is-up" : "is-down") : ""} />}
        {record && multi && <Tile icon={<Layers size={20} />} label="Weekly Multi" value={multi.result === "won" ? "Won" : multi.result === "lost" ? "Lost" : "–"}
          detail={multiRecapText(multi)} tone={multi.result === "won" ? "is-up" : multi.result === "lost" ? "is-down" : ""} />}
      </div>
      {(bestCall || worstMiss) && (
        <ul className="week-recap-lines">
          {bestCall && <li className="is-best"><CheckCircle2 size={16} /><span><strong>Best call:</strong> {bestCall.pick} when the bookies favoured {bestCall.oddsPick}. Final {bestCall.score}.</span></li>}
          {worstMiss && <li className="is-miss"><XCircle size={16} /><span><strong>Worst miss:</strong> we had {worstMiss.pick}. Final {worstMiss.score}.</span></li>}
        </ul>
      )}
      <p className="week-recap-note">Every pick is on the Results tab and every bet on Bet Results, win or lose.</p>
    </section>
  );
}
