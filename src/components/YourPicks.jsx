// "My Picks" tab: tap the team you think wins each game, before kickoff. Once every game is
// picked you can lock them early. Graded on the Results page against Fourth Down and the bookies.
import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import TeamLogo from "./TeamLogo.jsx";
import { seasonYearOf } from "../services/seasonWeeks.js";
import { FIRST_PICKS_WEEK, loadMyPicks, lockMyPicks, pickKey, saveMyPick } from "../services/userPicks.js";

const seasonOf = (row) => Number(row.season) || seasonYearOf(row.kickoff);
const keyOf = (game) => pickKey(seasonOf(game), game.week, game.awayCode, game.homeCode);

export default function YourPicks({ games, now = () => Date.now() }) {
  const seasons = [...new Set((games || []).map(seasonOf).filter(Number.isFinite))];
  const season = seasons[0];
  const [state, setState] = useState({ loading: true, available: true, picks: new Map(), locked: new Set() });
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState(null);
  const [confirmLock, setConfirmLock] = useState(false);

  useEffect(() => {
    if (!season) return undefined;
    let active = true;
    loadMyPicks(season)
      .then((result) => { if (active) setState({ loading: false, locked: new Set(), ...result }); })
      .catch((loadError) => { if (active) { setState({ loading: false, available: true, picks: new Map(), locked: new Set() }); setError(loadError.message); } });
    return () => { active = false; };
  }, [season]);

  if (!season || !state.available || !games?.length) return null;
  const sorted = [...games].sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
  // The whole week locks when its first game kicks off (supabase/fan_picks.sql).
  const weekLock = sorted[0]?.kickoff;
  const started = () => !(Date.parse(weekLock) > now());
  const picked = sorted.filter((game) => state.picks.has(keyOf(game))).length;
  const open = sorted.filter((game) => !started(game));
  const openUnlocked = open.filter((game) => !state.locked.has(keyOf(game)));
  const allOpenPicked = open.length > 0 && open.every((game) => state.picks.has(keyOf(game)));
  const allLocked = open.length > 0 && openUnlocked.length === 0;
  const week = sorted[0]?.week;

  async function choose(game, team) {
    const key = keyOf(game);
    const current = state.picks.get(key);
    const next = current === team ? null : team;
    setSaving(key);
    setError(null);
    setConfirmLock(false);
    try {
      await saveMyPick({ season: seasonOf(game), week: game.week, awayCode: game.awayCode, homeCode: game.homeCode, pick: next, kickoff: weekLock });
      setState((previous) => {
        const picks = new Map(previous.picks);
        if (next) picks.set(key, next); else picks.delete(key);
        return { ...previous, picks };
      });
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(null);
    }
  }

  async function lockAll() {
    setSaving("lock");
    setError(null);
    try {
      const lockedNow = await lockMyPicks({ season, week });
      setState((previous) => ({ ...previous, locked: new Set([...previous.locked, ...lockedNow]) }));
      setConfirmLock(false);
    } catch (lockError) {
      setError(lockError.message);
    } finally {
      setSaving(null);
    }
  }

  return (
    <section className="card your-picks" aria-label="My picks">
      <div className="your-picks-heading">
        <span><small>WEEK {week}</small><strong>Who wins?</strong></span>
        <em>{state.loading ? "Loading…" : `${picked} of ${sorted.length} picked`}</em>
      </div>
      <p className="your-picks-note">
        {allLocked ? "Your picks are locked in. See how you go against Fourth Down and the bookies on the Results page."
          : started() ? "This week's picks are locked." : "Tap the team you think will win. Every pick locks when Thursday's game kicks off, or lock them all now once every game is picked."}
      </p>
      <ul className="your-picks-list">
        {sorted.map((game) => {
          const key = keyOf(game);
          const mine = state.picks.get(key);
          const kickedOff = started(game);
          const lockedByYou = state.locked.has(key);
          const locked = kickedOff || lockedByYou;
          return (
            <li key={key} className={locked ? "locked" : ""}>
              {[game.awayCode, "at", game.homeCode].map((team) => (team === "at" ? <span key="at" className="your-pick-at">at</span> : (
                <button key={team} type="button"
                  className={`your-pick-team${mine === team ? " chosen" : mine ? " not-chosen" : ""}`}
                  aria-pressed={mine === team} disabled={locked || saving !== null || state.loading}
                  onClick={() => choose(game, team)}>
                  <TeamLogo team={team} size={26} />
                  <span>{team}</span>
                </button>
              )))}
              {locked && <span className="your-pick-lock"><Lock size={14} aria-hidden="true" />
                {!mine ? (week >= FIRST_PICKS_WEEK ? `No pick: home team ${game.homeCode}` : "No pick")
                  : kickedOff ? "Locked" : "Locked in"}</span>}
            </li>
          );
        })}
      </ul>
      {!state.loading && allOpenPicked && !allLocked && (
        <div className="your-picks-lock-row">
          {confirmLock ? <>
            <p>Lock all {openUnlocked.length} pick{openUnlocked.length === 1 ? "" : "s"}? You won't be able to change {openUnlocked.length === 1 ? "it" : "them"}.</p>
            <div>
              <button type="button" className="your-picks-lock-button" disabled={saving !== null} onClick={lockAll}>
                <Lock size={16} aria-hidden="true" />{saving === "lock" ? "Locking…" : "Yes, lock them"}
              </button>
              <button type="button" className="your-picks-lock-cancel" disabled={saving !== null} onClick={() => setConfirmLock(false)}>Not yet</button>
            </div>
          </> : (
            <button type="button" className="your-picks-lock-button" disabled={saving !== null} onClick={() => setConfirmLock(true)}>
              <Lock size={16} aria-hidden="true" />Lock picks now
            </button>
          )}
        </div>
      )}
      {error && <p role="alert" className="your-picks-error">{error}</p>}
    </section>
  );
}

// Results page: your record against Fourth Down and the bookies, on the games you picked.
export function YourPicksRecord({ rows, compare }) {
  const seasons = [...new Set((rows || []).map(seasonOf).filter(Number.isFinite))];
  const [picks, setPicks] = useState(null);
  const seasonKey = seasons.join(",");
  useEffect(() => {
    let active = true;
    Promise.all(seasons.map((season) => loadMyPicks(season)))
      .then((results) => {
        if (!active) return;
        if (!results.some((result) => result.available)) { setPicks("unavailable"); return; }
        setPicks(new Map(results.flatMap((result) => [...result.picks])));
      })
      .catch(() => { if (active) setPicks("unavailable"); });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seasonKey]);
  if (!picks || picks === "unavailable") return null;
  const record = compare(rows, picks);
  const text = (entry) => (entry.total ? `${entry.correct}-${entry.total - entry.correct}` : "–");
  const pct = (entry) => (entry.percentage === null ? "" : `${entry.percentage.toFixed(0)}%`);
  return (
    <section className="card your-picks-record" aria-label="Your picks record">
      <div className="your-picks-record-head"><small>YOUR PICKS</small><h3>You vs Fourth Down vs the bookies</h3></div>
      {record.you.total === 0 ? (
        <p className="your-picks-note">No graded picks yet. Pick winners on the My Picks tab before kickoff; they're graded here once games finish.</p>
      ) : <>
        <div className="your-picks-record-grid">
          {[["You", record.you, "you"], ["Fourth Down", record.model, "model"], ["Bookies' favourite", record.bookies, "bookies"]].map(([label, entry, tone]) => (
            <div key={label} className={`your-picks-record-cell ${tone}`}>
              <small>{label}</small><strong>{text(entry)}</strong><span>{pct(entry)}</span>
            </div>
          ))}
        </div>
        <p className="your-picks-note">On the {record.you.total} game{record.you.total === 1 ? "" : "s"} you picked that have finished.</p>
      </>}
    </section>
  );
}
