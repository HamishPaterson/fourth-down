import { teamNewsSentence } from "../services/teamNewsChanges.js";
import { teamNickname } from "../services/teamAccent.js";

// Late team news beside a saved pick, worked out on the server after the NFL's later injury
// reports (api-lib/predictionNewsUpdates.js). The saved pick never changes; this says what the
// model would now say, so the reader can weigh it. Nothing here is worked out on the device.
export default function LateNewsUpdate({ update, awayCode, homeCode, className = "" }) {
  if (!update) return null;
  const percent = (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value) * 100) : null);
  const side = (code) => (code === homeCode ? "home" : code === awayCode ? "away" : null);
  const nowFor = (code) => percent(side(code) === "home" ? update.homeWinProbability : update.awayWinProbability);
  const wasFor = (code) => percent(side(code) === "home" ? update.savedHomeWinProbability : update.savedAwayWinProbability);
  const saved = update.savedPick;
  const checked = formatWhen(update.checkedAt);
  const forecast = update.weatherChanged ? describeForecast(update.weather?.after) : null;
  let model = null;
  if (update.pickChanged && update.pick) {
    model = `With this news the model now favours the ${teamNickname(update.pick)} (${nowFor(update.pick)}%). ` +
      `Our pick stays the ${teamNickname(saved)} as it was made, and is graded that way.`;
  } else if (saved && nowFor(saved) !== null) {
    const was = wasFor(saved);
    model = `With this news the model still has the ${teamNickname(saved)} ahead: ${nowFor(saved)}% to win` +
      `${was !== null && was !== nowFor(saved) ? ` (was ${was}%)` : ""}.`;
  }
  return (
    <section className={`late-news-update${update.pickChanged ? " is-flipped" : ""} ${className}`.trim()} role="status">
      <span className="eyebrow">Team news since this pick</span>
      {update.changes?.length > 0 && (
        <ul>{update.changes.map((change) => (
          <li key={`${change.team}:${change.name}`} className={`is-${change.kind}`}>{teamNewsSentence(change, teamNickname)}</li>
        ))}</ul>
      )}
      {forecast && <p>Latest forecast: {forecast}.</p>}
      {model && <p className="late-news-model">{model}</p>}
      {checked && <small>Checked {checked}.</small>}
    </section>
  );
}

function describeForecast(weather) {
  if (!weather) return null;
  const parts = [];
  if (Number.isFinite(weather.temperature)) parts.push(`${Math.round(weather.temperature)}°C`);
  if (Number.isFinite(weather.windSpeed)) parts.push(`wind ${Math.round(weather.windSpeed)} km/h`);
  if (Number.isFinite(weather.precipitation)) parts.push(`${Math.round(weather.precipitation)}% chance of rain`);
  return parts.length ? parts.join(", ") : null;
}

function formatWhen(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}
