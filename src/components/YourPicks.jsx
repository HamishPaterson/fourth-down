// "Your picks" on the Picks page: tap the team you think wins each game, before kickoff.
// Saved to your account and graded on the Results page against Fourth Down and the bookies.
import { useEffect, useState } from "react";
import { Lock } from "lucide-react";
import TeamLogo from "./TeamLogo.jsx";
import { loadMyPicks, pickKey, saveMyPick } from "../services/userPicks.js";

const seasonOf = (row) => Number(row.season) || new Date(row.kickoff).getUTCFullYear();

export default function YourPicks({ games, now = () => Date.now() }) {
  const seasons = [...new Set((games || []).map(seasonOf).filter(Number.isFinite))];
  const season = seasons[0];
  const [state, setState] = useState({ loading: true, available: true, picks: new Map() });
  const [saving, setSaving] = useState(null);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(true);

  useEffect(() => {
    if (!season) return undefined;
    let active = true;
    loadMyPicks(season)
      .then((result) => { if (active) setState({ loading: false, ...result }); })
      .catch((loadError) => { if (active) { setState({ loading: false, available: true, picks: new Map() }); setError(loadError.message); } });
    return () => { active = false; };
  }, [season]);

  if (!season || !state.available || !games?.length) return null;
  const sorted = [...games].sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
  const picked = sorted.filter((game) => state.picks.has(pickKey(seasonOf(game), game.week, game.awayCode, game.homeCode))).length;

  async function choose(game, team) {
    const key = pickKey(seasonOf(game), game.week, game.awayCode, game.homeCode);
    const current = state.picks.get(key);
    const next = current === team ? null : team;
    setSaving(key);
    setError(null);
    try {
      await saveMyPick({ season: seasonOf(game), week: game.week, awayCode: game.awayCode, homeCode: game.homeCode, pick: next, kickoff: game.kickoff });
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

  return (
    <section className="card your-picks" aria-label="Your picks">
      <button type="button" className="your-picks-heading" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span><small>YOUR PICKS</small><strong>Who wins?</strong></span>
        <em>{state.loading ? "Loading…" : `${picked} of ${sorted.length} picked`}</em>
      </button>
      {open && <>
        <p className="your-picks-note">Tap the team you think will win. Picks lock at kickoff; see how you compare with Fourth Down and the bookies on the Results page.</p>
        <ul className="your-picks-list">
          {sorted.map((game) => {
            const key = pickKey(seasonOf(game), game.week, game.awayCode, game.homeCode);
            const mine = state.picks.get(key);
            const locked = !(Date.parse(game.kickoff) > now());
            return (
              <li key={key} className={locked ? "locked" : ""}>
                {[game.awayCode, "at", game.homeCode].map((team) => (team === "at" ? <span key="at" className="your-pick-at">at</span> : (
                  <button key={team} type="button" className={`your-pick-team${mine === team ? " chosen" : ""}`}
                    aria-pressed={mine === team} disabled={locked || saving === key || state.loading}
                    onClick={() => choose(game, team)}>
                    <TeamLogo team={team} size={26} />
                    <span>{team}</span>
                  </button>
                )))}
                {locked && <span className="your-pick-lock"><Lock size={14} aria-hidden="true" />{mine ? "Locked" : "No pick"}</span>}
              </li>
            );
          })}
        </ul>
        {error && <p role="alert" className="your-picks-error">{error}</p>}
      </>}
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
        <p className="your-picks-note">No graded picks yet. Pick winners on the Picks page before kickoff; they're graded here once games finish.</p>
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
