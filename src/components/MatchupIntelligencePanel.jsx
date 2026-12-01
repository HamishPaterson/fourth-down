import { teamNickname } from "../services/teamAccent.js";
import { buildMatchupPlayerNotes } from "../services/matchupPlayerNotes.js";
import { recordText, winningTeamLine, winningTeamSummary } from "../services/winningTeamNotes.js";

// A stats-page breakdown of the matchup: each offence against the defence it faces,
// the edges that actually move Fourth Down's projection (with the numbers behind them),
// the expected game script and a plain bottom line. Every figure comes from the saved
// prediction's matchup signals; nothing here is invented or rounded into adjectives.

const nick = (code) => teamNickname(code) || code;
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const epa = (value) => finite(value) ? `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(2)}` : "—";
const pct = (value) => finite(value) ? `${(value * 100).toFixed(1)}%` : "—";
const points = (value) => `${Math.abs(value) < 0.1 ? Math.abs(value).toFixed(2) : Math.abs(value).toFixed(1)} pts`;

// How each matchup is read: the offence's number, then what the defence allows (or, for
// pressure, how often the offence is pressured and how often the defence gets there).
const ROWS = [
  { layer: "passMatchup", label: "Passing EPA per dropback", format: epa,
    offence: (t, v) => `${t} average ${v} EPA per dropback`, defence: (t, v) => `${t}’ pass defence allows ${v}` },
  { layer: "rushMatchup", label: "Rushing EPA per carry", format: epa,
    offence: (t, v) => `${t} average ${v} EPA per carry`, defence: (t, v) => `${t}’ run defence allows ${v}` },
  { layer: "successMatchup", label: "Success rate", format: pct,
    offence: (t, v) => `${t} gain the yards they need on ${v} of plays`, defence: (t, v) => `${t} allow a ${v} success rate` },
  { layer: "explosiveMatchup", label: "Explosive plays", format: pct,
    offence: (t, v) => `${t} turn ${v} of plays into big gains`, defence: (t, v) => `${t} give up big plays on ${v}` },
  { layer: "pressureMatchup", label: "Pressure (sacks + hits)", format: pct, offenceNote: "faced", defenceNote: "created",
    offence: (t, v) => `${t} have been pressured on ${v} of dropbacks`, defence: (t, v) => `${t} get pressure on ${v}` },
  { layer: "thirdDownMatchup", label: "Third-down conversions", format: pct, situational: true,
    offence: (t, v) => `${t} convert ${v} of third downs`, defence: (t, v) => `${t} allow ${v}` },
  { layer: "redZoneMatchup", label: "Red-zone touchdowns", format: pct, situational: true,
    offence: (t, v) => `${t} score touchdowns on ${v} of red-zone trips`, defence: (t, v) => `${t} allow ${v}` },
];

const TITLES = {
  passMatchup: "Passing game", rushMatchup: "Running game", successMatchup: "Staying on schedule",
  explosiveMatchup: "Big plays", pressureMatchup: "Pass rush vs protection",
  thirdDownMatchup: "Third down", redZoneMatchup: "Red zone",
};

// Offence value and defence value for one side of a signal (side = the team with the ball).
function sideValues(signal, side) {
  const matchup = signal?.matchups?.[side];
  if (!matchup) return null;
  if (signal.phase === "2A") {
    return { offence: matchup.offensiveRate, defence: matchup.defensiveRateAllowed, league: matchup.leagueAverage };
  }
  return { offence: matchup.offensiveMetric?.value, defence: matchup.defensiveMetric?.value, league: null };
}

function OffenceTable({ signals, offenceSide, offence, defence }) {
  const rows = ROWS.map((row) => {
    const signal = signals.find((entry) => entry.layer === row.layer && entry.available !== false);
    const values = signal && sideValues(signal, offenceSide);
    return values && (finite(values.offence) || finite(values.defence)) ? { row, values } : null;
  }).filter(Boolean);
  if (!rows.length) return null;
  const hasLeague = rows.some(({ values }) => finite(values.league));
  return (
    <div className="matchup-breakdown-block">
      <h4>When the {nick(offence)} have the ball</h4>
      <table className="matchup-breakdown-table">
        <thead>
          <tr>
            <th scope="col">Stat</th>
            <th scope="col">{nick(offence)} offence</th>
            <th scope="col">{nick(defence)} defence</th>
            {hasLeague && <th scope="col">NFL avg</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ row, values }) => (
            <tr key={row.layer}>
              <th scope="row">{row.label}</th>
              <td>{row.format(values.offence)}{row.offenceNote && <small> {row.offenceNote}</small>}</td>
              <td>{row.format(values.defence)}{row.defenceNote ? <small> {row.defenceNote}</small> : <small> allowed</small>}</td>
              {hasLeague && <td className="league">{finite(values.league) ? row.format(values.league) : ""}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// One edge in plain English with both sides of the ball and what it is worth.
function edgeSentence(signal) {
  const row = ROWS.find((entry) => entry.layer === signal.layer);
  const team = signal.advantagedTeam, rival = signal.disadvantagedTeam;
  const teamSide = team === signal.homeTeam ? "home" : "away";
  const rivalSide = teamSide === "home" ? "away" : "home";
  const own = sideValues(signal, teamSide), theirs = sideValues(signal, rivalSide);
  if (!row || !own || !theirs) return null;
  const parts = [];
  if (finite(own.offence) && finite(own.defence)) {
    parts.push(`${row.offence(nick(team), row.format(own.offence))}, and the ${row.defence(nick(rival), row.format(own.defence))}.`);
  }
  if (finite(theirs.offence) && finite(theirs.defence)) {
    parts.push(`Going the other way, ${row.offence(nick(rival), row.format(theirs.offence))} against a ${nick(team)} defence that ${signal.layer === "pressureMatchup" ? `gets pressure on ${row.format(theirs.defence)}` : `allows ${row.format(theirs.defence)}`}.`);
  }
  if (finite(own.league)) parts.push(`The league average is ${row.format(own.league)}.`);
  return parts.join(" ");
}

function gameScript(prediction) {
  const mix = prediction.matchupIntelligence?.playMix || {};
  return ["away", "home"].map((side) => {
    const own = mix[side];
    if (!own?.available) return null;
    return {
      code: prediction[side].code,
      pass: own.passRate, plays: own.expectedPlays, possessions: own.expectedPossessions,
    };
  }).filter(Boolean);
}

function AgainstWinningTeams({ splits, away, home }) {
  const teams = [away, home].map((code) => ({ code, split: splits?.teams?.[code] }))
    .filter((team) => team.split?.gamesPlayed > 0);
  if (!teams.length) return null;
  const summary = winningTeamSummary(splits.teams[away], splits.teams[home], { away: nick(away), home: nick(home) });
  return <>
    <h4>Against winning teams</h4>
    <div className="matchup-breakdown-winning">
      {teams.map(({ code, split }) => (
        <div key={code}>
          <strong>{nick(code)}</strong>
          <span className="matchup-breakdown-winning-record">{recordText(split.vsWinning)} <small>vs .500+</small></span>
          <p>{winningTeamLine(split, nick(code))}</p>
        </div>
      ))}
    </div>
    {summary && <p>{summary}</p>}
    <p className="matchup-breakdown-key">
      A .500 or better team has won at least half its games so far this season (ties count as half). Records cover
      regular-season games before this week. This is shown for context and isn't part of Fourth Down's prediction.
    </p>
  </>;
}

function PlayersToWatch({ teams }) {
  return <>
    <h4>Players to watch</h4>
    <div className="matchup-breakdown-players">
      {teams.map((team) => (
        <div key={team.code} className="matchup-breakdown-player-team">
          <strong className="matchup-breakdown-player-team-name">{team.nick}</strong>
          <ul>
            {team.notes.map((note) => (
              <li key={note.name}>
                <span className="matchup-breakdown-role">{note.role}</span>
                <div>
                  <p>{note.text}{note.status && <em className="matchup-breakdown-status"> {note.status}</em>}</p>
                  {note.matchup && <p className="matchup-breakdown-player-matchup">{note.matchup}</p>}
                </div>
              </li>
            ))}
          </ul>
          {team.unavailable.length > 0 && (
            <p className="matchup-breakdown-unavailable">
              Not expected to play: {team.unavailable.map((entry) => `${entry.name} (${entry.status})`).join(", ")}.
            </p>
          )}
        </div>
      ))}
    </div>
    <p className="matchup-breakdown-key">
      Player numbers come from play-by-play for games before this week, leaving out garbage time (when one side
      is already almost certain to win), so they can sit a little below box-score totals. Defence ranks are out of
      all 32 teams for the same games. Availability is the team news at the time of the prediction.
    </p>
  </>;
}

export default function MatchupIntelligencePanel({ prediction, playerMetrics = null, personnelViews = null, defenceRanks = null, winningSplits = null }) {
  const intelligence = prediction?.matchupIntelligence;
  if (!intelligence?.available) return null;
  const away = prediction.away.code, home = prediction.home.code;
  const signals = intelligence.signals || [];
  const edges = signals.filter((signal) => signal.explanationSafe && Math.abs(signal.modelMarginContribution) >= .05)
    .sort((a, b) => Math.abs(b.modelMarginContribution) - Math.abs(a.modelMarginContribution))
    .slice(0, 4);
  const script = gameScript(prediction);
  const playerTeams = buildMatchupPlayerNotes({ prediction, playerMetrics, personnelViews, defenceRanks });
  const winner = prediction.winner;
  const loser = winner === away ? home : winner === home ? away : null;
  const winnerProbability = finite(prediction.winnerWinProbability) ? prediction.winnerWinProbability : null;
  const winnerScore = winner ? prediction[winner === away ? "away" : "home"].score : null;
  const loserScore = winner ? prediction[winner === away ? "home" : "away"].score : null;
  const edgeTotals = edges.reduce((totals, signal) => {
    totals[signal.advantagedTeam] = (totals[signal.advantagedTeam] || 0) + Math.abs(signal.modelMarginContribution);
    return totals;
  }, {});

  return (
    <section className="card prediction-explanation-card matchup-breakdown">
      <span className="eyebrow">MATCHUP BREAKDOWN</span>
      <h3>{nick(away)} at {nick(home)}</h3>

      <div className="matchup-breakdown-tables">
        <OffenceTable signals={signals} offenceSide="away" offence={away} defence={home} />
        <OffenceTable signals={signals} offenceSide="home" offence={home} defence={away} />
      </div>
      <p className="matchup-breakdown-key">
        EPA is expected points added: above zero is better than an average NFL play for an offence, and a defence
        wants the number it allows as low as possible. Success rate counts plays that gain enough yards to stay on schedule.
      </p>

      <h4>Where the game is won</h4>
      {edges.length ? (
        <ul className="matchup-breakdown-edges">
          {edges.map((signal) => (
            <li key={signal.layer}>
              <strong>{TITLES[signal.layer] || signal.category}: {nick(signal.advantagedTeam)} edge</strong>
              <span className="matchup-breakdown-points">+{points(signal.modelMarginContribution)}</span>
              <p>{edgeSentence(signal)}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p>Neither side has a clear statistical edge in these head-to-head numbers, so the projection rests on overall team strength.</p>
      )}

      <AgainstWinningTeams splits={winningSplits} away={away} home={home} />

      {playerTeams && <PlayersToWatch teams={playerTeams} />}

      {script.length > 0 && <>
        <h4>Expected game script</h4>
        <div className="matchup-breakdown-script">
          {script.map((team) => (
            <div key={team.code}>
              <strong>{nick(team.code)}</strong>
              <span>{pct(team.pass)} pass · {pct(1 - team.pass)} run</span>
              <span>About {Math.round(team.plays)} plays{finite(team.possessions) ? ` on ${Math.round(team.possessions)} drives` : ""}</span>
            </div>
          ))}
        </div>
      </>}

      <h4>Bottom line</h4>
      <p>
        {winner && winnerScore === loserScore
          ? `Fourth Down projects ${winnerScore}–${loserScore}, close to a coin flip${winnerProbability !== null ? `, with the ${nick(winner)} winning ${Math.round(winnerProbability * 100)}% of the time` : ` with a slight lean to the ${nick(winner)}`}. `
          : winner
          ? `Fourth Down has the ${nick(winner)} winning ${winnerScore}–${loserScore}${winnerProbability !== null ? `, a ${Math.round(winnerProbability * 100)}% chance` : ""}. `
          : `Fourth Down can't separate these two: the projection is ${prediction.away.score}–${prediction.home.score}. `}
        {winner && edgeTotals[winner]
          ? `The head-to-head edges above add about ${points(edgeTotals[winner])} for the ${nick(winner)}${edgeTotals[loser] ? ` (and ${points(edgeTotals[loser])} back for the ${nick(loser)})` : ""}; the rest of the margin comes from overall team strength, quarterback play, injuries and home field.`
          : winner ? `This lean comes mostly from overall team strength, quarterback play, injuries and home field rather than one standout matchup.` : ""}
      </p>
    </section>
  );
}
