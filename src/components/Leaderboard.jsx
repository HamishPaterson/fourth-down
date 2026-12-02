// Leaderboard on the My Picks tab: everyone with a nickname, ranked by winners picked right, with
// Fourth Down and the bookies' favourite as benchmarks. Season or a single week.
import { useEffect, useState } from "react";
import { ChevronDown, EyeOff, Trophy } from "lucide-react";
import TeamLogo from "./TeamLogo.jsx";
import { checkNickname, loadLeaderboard, loadNickname, loadPlayerPicks, percentRight, removeNickname, saveNickname } from "../services/leaderboard.js";

// A player's picks for one week, under their row. Shown only once your own picks for the week are locked.
function PlayerPicks({ nickname, season, week }) {
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    let active = true;
    loadPlayerPicks({ nickname, season, week }).then((result) => { if (active) setState({ loading: false, ...result }); })
      .catch((error) => { if (active) setState({ loading: false, error: error.message }); });
    return () => { active = false; };
  }, [nickname, season, week]);
  if (state.loading) return <p className="leaderboard-picks-note">Loading Week {week} picks…</p>;
  if (state.error) return <p role="alert" className="your-picks-error">{state.error}</p>;
  const games = state.games || [];
  const hidden = games.filter((game) => game.hidden).length;
  const shown = games.filter((game) => game.pick);
  if (!state.canView) {
    return <p className="leaderboard-picks-note"><EyeOff size={14} aria-hidden="true" />
      Lock in all your Week {week} picks to see the picks of everyone else who has locked theirs.</p>;
  }
  if (!shown.length) {
    return <p className="leaderboard-picks-note">{hidden ? `They haven't locked their Week ${week} picks.` : `No Week ${week} picks yet.`}</p>;
  }
  return (
    <div className="leaderboard-picks">
      <small>Week {week}</small>
      <ul>
        {shown.map((game) => {
          const result = !game.winner || game.winner === "TIE" ? "" : game.winner === game.pick ? "is-right" : "is-wrong";
          return (
            <li key={`${game.awayCode}@${game.homeCode}`} className={result}>
              <span className="leaderboard-picks-game">{game.awayCode} at {game.homeCode}</span>
              <span className="leaderboard-picks-pick"><TeamLogo team={game.pick} size={20} />{game.pick}
                {game.defaulted && <em>home team</em>}</span>
            </li>
          );
        })}
      </ul>
      {hidden > 0 && <p className="leaderboard-picks-note"><EyeOff size={14} aria-hidden="true" /> {hidden} more not locked yet.</p>}
    </div>
  );
}

function NicknameForm({ current, onSaved, onCancel }) {
  const [value, setValue] = useState(current || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    const checked = checkNickname(value);
    if (!checked.ok) { setError(checked.error); return; }
    setSaving(true); setError("");
    try { onSaved(await saveNickname(checked.name)); } catch (saveError) { setError(saveError.message); } finally { setSaving(false); }
  }
  return (
    <form className="leaderboard-name-form" onSubmit={submit}>
      <label htmlFor="leaderboard-nickname">{current ? "Change your nickname" : "Pick a nickname to join the leaderboard"}</label>
      <div>
        <input id="leaderboard-nickname" value={value} maxLength={20} autoComplete="nickname" placeholder="e.g. Hamo"
          onChange={(event) => setValue(event.target.value)} />
        <button type="submit" disabled={saving}>{saving ? "Saving…" : current ? "Save" : "Join"}</button>
        {onCancel && <button type="button" className="leaderboard-name-cancel" onClick={onCancel}>Cancel</button>}
      </div>
      <small>Only your nickname and score are shown. Never your email.</small>
      {error && <p role="alert" className="your-picks-error">{error}</p>}
    </form>
  );
}

export default function Leaderboard({ season = 2026, latestWeek }) {
  const [week, setWeek] = useState("all");
  const [board, setBoard] = useState({ loading: true });
  const [name, setName] = useState({ loading: true, nickname: null });
  const [editing, setEditing] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [openPlayer, setOpenPlayer] = useState(null);

  useEffect(() => {
    let active = true;
    loadNickname().then((result) => { if (active) setName({ loading: false, ...result }); })
      .catch(() => { if (active) setName({ loading: false, available: true, nickname: null }); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    setBoard({ loading: true });
    loadLeaderboard({ season, week }).then((result) => { if (active) setBoard({ loading: false, ...result }); })
      .catch((error) => { if (active) setBoard({ loading: false, error: error.message }); });
    return () => { active = false; };
  }, [season, week, refresh]);

  if (board.available === false || name.available === false) {
    return <section className="card leaderboard"><p className="your-picks-note">The leaderboard is coming soon.</p></section>;
  }
  const weeks = Array.from({ length: latestWeek || 1 }, (_, index) => index + 1);
  const saved = (nickname) => { setName({ loading: false, available: true, nickname }); setEditing(false); setRefresh((n) => n + 1); };

  return (
    <section className="card leaderboard" aria-label="Leaderboard">
      <div className="leaderboard-head">
        <span><small>LEADERBOARD</small><strong>Who picks best?</strong></span>
        <select value={week} onChange={(event) => setWeek(event.target.value)} aria-label="Leaderboard period">
          <option value="all">Season</option>
          {weeks.map((value) => <option key={value} value={value}>Week {value}</option>)}
        </select>
      </div>

      {!name.loading && (!name.nickname || editing) && (
        <NicknameForm current={name.nickname} onSaved={saved} onCancel={name.nickname ? () => setEditing(false) : null} />
      )}
      {name.nickname && !editing && (
        <p className="leaderboard-you">You're on the board as <strong>{name.nickname}</strong>.
          <button type="button" onClick={() => setEditing(true)}>Change</button>
          <button type="button" onClick={async () => { await removeNickname().catch(() => {}); setName({ loading: false, available: true, nickname: null }); setRefresh((n) => n + 1); }}>Leave</button>
        </p>
      )}

      {board.loading && <p className="your-picks-note">Loading the leaderboard…</p>}
      {board.error && <p role="alert" className="your-picks-error">{board.error}</p>}
      {!board.loading && !board.error && <>
        {board.players.length === 0 ? (
          <p className="your-picks-note">No one's on the board {week === "all" ? "yet" : `for Week ${week} yet`}. Join with a nickname and make your picks; scores appear as games finish.</p>
        ) : (
          <ol className="leaderboard-list">
            {board.players.map((row) => (
              <li key={row.nickname} className={`${row.is_me ? "is-me" : ""}${openPlayer === row.nickname ? " is-open" : ""}`}>
                <button type="button" className="leaderboard-row" aria-expanded={openPlayer === row.nickname}
                  onClick={() => setOpenPlayer((current) => (current === row.nickname ? null : row.nickname))}>
                  <span className="leaderboard-rank">{row.rank === 1 ? <Trophy size={16} aria-label="First" /> : row.rank ?? "–"}</span>
                  <span className="leaderboard-name">{row.nickname}{row.is_me && <small>You</small>}</span>
                  <span className="leaderboard-score">{row.picked ? <><strong>{row.correct}</strong>/{row.picked}</> : <span aria-label="No results yet">–</span>}</span>
                  <span className="leaderboard-pct">{row.picked ? `${percentRight(row)}%` : ""}</span>
                  <ChevronDown size={16} aria-hidden="true" className="leaderboard-chevron" />
                </button>
                {openPlayer === row.nickname && <PlayerPicks nickname={row.nickname} season={season} week={week === "all" ? latestWeek : week} />}
              </li>
            ))}
          </ol>
        )}
        {board.benchmarks.some((row) => row.picked) && (
          <ul className="leaderboard-benchmarks">
            {board.benchmarks.filter((row) => row.picked).map((row) => (
              <li key={row.kind}><span>{row.nickname}</span><span><strong>{row.correct}</strong>/{row.picked} · {percentRight(row)}%</span></li>
            ))}
          </ul>
        )}
      </>}
      <p className="leaderboard-note">One point for each winner picked right. Ties share a place. A tied game counts for nobody. Lock in your picks for the week, then tap a name to see theirs once they've locked too.</p>
    </section>
  );
}
