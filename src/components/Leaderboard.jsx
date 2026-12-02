// Leaderboard on the My Picks tab: everyone with a nickname, ranked by winners picked right, with
// Fourth Down and the bookies' favourite as benchmarks. Season or a single week.
import { useEffect, useState } from "react";
import { Trophy } from "lucide-react";
import { checkNickname, loadLeaderboard, loadNickname, percentRight, removeNickname, saveNickname } from "../services/leaderboard.js";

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
          <p className="your-picks-note">No one's on the board {week === "all" ? "yet" : `for Week ${week} yet`}. Scores appear once games finish.</p>
        ) : (
          <ol className="leaderboard-list">
            {board.players.map((row) => (
              <li key={row.nickname} className={row.is_me ? "is-me" : ""}>
                <span className="leaderboard-rank">{row.rank === 1 ? <Trophy size={16} aria-label="First" /> : row.rank}</span>
                <span className="leaderboard-name">{row.nickname}{row.is_me && <small>You</small>}</span>
                <span className="leaderboard-score"><strong>{row.correct}</strong>/{row.picked}</span>
                <span className="leaderboard-pct">{percentRight(row) ?? "–"}%</span>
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
      <p className="leaderboard-note">One point for each winner picked right. Ties share a place. A tied game counts for nobody.</p>
    </section>
  );
}
