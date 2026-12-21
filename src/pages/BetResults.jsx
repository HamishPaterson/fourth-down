// "Bet Results" tab: how often Fourth Down's Best Bets and Weekly Multis come in, by market,
// with each market's tips listed underneath. The winner-pick record stays on the Results tab.
import { useState } from "react";
import BettingRecord from "../components/BettingRecord.jsx";
import { getCalendarWeek } from "../services/weekLifecycle.js";
import { weekLabel } from "../services/seasonWeeks.js";

export default function BetResults() {
  const [week, setWeek] = useState("all");
  const weeks = Array.from({ length: getCalendarWeek() }, (_, index) => index + 1);
  return (
    <section className="results-page bet-results-page">
      <div className="section-heading results-heading">
        <div>
          <span className="eyebrow">BEST BETS AND MULTIS</span>
          <h1>Bet Results</h1>
        </div>
        <label className="results-week-filter">
          Week
          <select value={week} onChange={(event) => setWeek(event.target.value)}>
            <option value="all">Whole season</option>
            {weeks.map((value) => <option key={value} value={value}>{weekLabel(value)}</option>)}
          </select>
        </label>
      </div>
      <BettingRecord week={week} />
    </section>
  );
}
