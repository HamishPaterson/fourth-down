// "My Picks" tab: the signed-in user's winner for each game of the week, and the leaderboard.
// The games are Fourth Down's saved predictions, the same ones the database accepts picks for
// (supabase/fan_picks.sql).
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import YourPicks from "../components/YourPicks.jsx";
import Leaderboard from "../components/Leaderboard.jsx";
import { fetchSharedPredictionLedger } from "../services/sharedPredictionLedger.js";
import { getCalendarWeek } from "../services/weekLifecycle.js";
import { weekGames } from "../services/userPicks.js";

const SEASON = 2026;

export default function MyPicks() {
  const calendarWeek = getCalendarWeek();
  const [week, setWeek] = useState(calendarWeek);
  const [view, setView] = useState("picks");
  const [state, setState] = useState({ loading: true, games: [], error: null });

  useEffect(() => {
    if (view !== "picks") return undefined;
    const controller = new AbortController();
    setState({ loading: true, games: [], error: null });
    fetchSharedPredictionLedger({ season: SEASON, week, signal: controller.signal })
      .then((snapshots) => setState({ loading: false, games: weekGames(snapshots, week), error: null }))
      .catch((error) => { if (error?.name !== "AbortError") setState({ loading: false, games: [], error: "This week's games couldn't be loaded" }); });
    return () => controller.abort();
  }, [week, view]);

  return (
    <section className="results-page my-picks-page">
      <div className="section-heading results-heading my-picks-head">
        <div>
          <span className="eyebrow">YOUR TIPS</span>
          <h1>My Picks</h1>
          <p>Pick the winner of every game, then see where you rank against everyone else.</p>
        </div>
        {view === "picks" && (
          <div className="my-picks-weeks" role="group" aria-label="Choose week">
            <button type="button" aria-label="Previous week" disabled={week <= 1} onClick={() => setWeek(week - 1)}><ChevronLeft size={18} aria-hidden="true" /></button>
            <span>Week {week}</span>
            <button type="button" aria-label="Next week" disabled={week >= calendarWeek} onClick={() => setWeek(week + 1)}><ChevronRight size={18} aria-hidden="true" /></button>
          </div>
        )}
      </div>

      <div className="roster-tabs conference-subnav my-picks-tabs" role="tablist" aria-label="My Picks view">
        {[["picks", "My Picks"], ["leaderboard", "Leaderboard"]].map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={view === id}
            className={view === id ? "roster-tab active" : "roster-tab"} onClick={() => setView(id)}>{label}</button>
        ))}
      </div>

      {view === "leaderboard" ? <Leaderboard season={SEASON} latestWeek={calendarWeek} /> : <>
        {state.loading && <p className="your-picks-note">Loading Week {week}…</p>}
        {state.error && <p role="alert" className="your-picks-error">{state.error}</p>}
        {!state.loading && !state.error && state.games.length === 0 && (
          <p className="your-picks-note">Week {week}'s predictions aren't out yet. They're published on Tuesday evening, Brisbane time.</p>
        )}
        {state.games.length > 0 && <YourPicks key={week} games={state.games} />}
      </>}

      <p className="my-picks-footnote">
        Missed a game? Once you've picked at least one game in a week, any game you haven't picked by kickoff
        counts as the bookies' favourite.
      </p>
    </section>
  );
}
