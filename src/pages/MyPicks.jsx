// "My Picks" tab: the signed-in user's winner for each game of the week, and the leaderboard.
// The games are Fourth Down's saved predictions, the same ones the database accepts picks for
// (supabase/fan_picks.sql).
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import YourPicks from "../components/YourPicks.jsx";
import Leaderboard, { NicknameForm } from "../components/Leaderboard.jsx";
import { loadNickname } from "../services/leaderboard.js";
import { fetchSharedPredictionLedger } from "../services/sharedPredictionLedger.js";
import { getCalendarWeek } from "../services/weekLifecycle.js";
import { weekGames } from "../services/userPicks.js";
import { weekLabel, weekPhrase } from "../services/seasonWeeks.js";

const SEASON = 2026;

export default function MyPicks() {
  const calendarWeek = getCalendarWeek();
  const [week, setWeek] = useState(calendarWeek);
  const [view, setView] = useState("picks");
  const [state, setState] = useState({ loading: true, games: [], error: null });
  // A nickname is required before picking, so everyone who picks is on the leaderboard.
  const [name, setName] = useState({ loading: true, nickname: null });

  useEffect(() => {
    let active = true;
    loadNickname().then((result) => { if (active) setName({ loading: false, ...result }); })
      .catch(() => { if (active) setName({ loading: false, available: true, nickname: null, error: true }); });
    return () => { active = false; };
  }, [view]);
  const needsName = !name.loading && name.available !== false && !name.nickname;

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
            <span>{weekLabel(week)}</span>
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
        {state.loading && <p className="your-picks-note">Loading {weekPhrase(week)}…</p>}
        {state.error && <p role="alert" className="your-picks-error">{state.error}</p>}
        {!state.loading && !state.error && state.games.length === 0 && (
          <p className="your-picks-note">Predictions for {weekPhrase(week)} aren't out yet. They're published on Tuesday evening, Brisbane time.</p>
        )}
        {state.games.length > 0 && name.loading && <p className="your-picks-note">Loading…</p>}
        {state.games.length > 0 && needsName && (
          <NicknameForm label="Choose a nickname to make your picks" onSaved={(nickname) => setName({ loading: false, available: true, nickname })} />
        )}
        {state.games.length > 0 && !name.loading && !needsName && <YourPicks key={week} games={state.games} />}
      </>}

      <p className="my-picks-footnote">
        All picks for the week lock when Thursday's game kicks off. Any game you haven't picked by then
        counts as the home team.
      </p>
    </section>
  );
}
