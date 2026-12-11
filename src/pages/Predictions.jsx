import { useEffect, useMemo, useState } from "react";
import { apiFetch as fetch } from "../services/supabaseAuth.js";
import { CheckCircle2, ChevronRight, CircleHelp, CloudSun, Lock, LockOpen, MapPin, Swords, Wind, XCircle } from "lucide-react";
import TeamLogo from "../components/TeamLogo.jsx";
import { TEAM_NAMES } from "../data.js";
import { getTeamTheme } from "../services/teamThemes.js";
import { teamNickname } from "../services/teamAccent.js";
import {
  readPredictionLedger,
  CURRENT_MODEL_KEY,
  CURRENT_MODEL_VERSION,
} from "../services/predictionLedger.js";
import { fetchWeekDisplayView } from "../services/sharedPredictionLedger.js";
import { findOddsForGame, getCoreMarket, getNflOddsWithProps } from "../services/oddsApi.js";
import { CHECK_PRICE_NOTE, combinedDecimalOdds, formatAustralianOdds, multiWorthItPrice, usableDecimalOdds, worthItPrice } from "../services/oddsDisplay.js";

const worthItText = (bet) => { const price = worthItPrice(bet?.modelProbability); return price ? `$${price.toFixed(2)} or better` : null; };
import { getPlayerRating, resolveFullPlayerName } from "../services/playerRatings.js";
import { getGamesWeather } from "../services/serverWeather.js";
import { playerDiagnosticSummary, scorerProbabilityLabel, tdBettingDisplay } from "../services/playerBetDiagnostics.js";
import { isQualifiedBestBet, selectTdModelPick } from "../services/bestBetsService.js";
import { isFinalGame, resultGameKey, withGameResult, completedPickLabel } from "../services/gameResults.js";
import { getCalendarWeek, getDefaultWeek } from "../services/weekLifecycle.js";
import FourthDownLoader from "../components/FourthDownLoader.jsx";
import { finalReportAt, pickIsFinal } from "../services/pickStatus.js";
import WeekRecap from "../components/WeekRecap.jsx";
import { weekRecap } from "../services/weekRecap.js";
import { sameGameIdea } from "../services/sameGameIdeas.js";
import { shouldShowBlockingLoader } from "../components/fourthDownLoader.js";
import { readWeekView, saveWeekView } from "../services/weekViewStore.js";
import { glanceGames } from "../services/glanceGames.js";
import { liveKey, liveScoreMap, liveScoreText, needsLiveScores } from "../services/liveScores.js";

const SEASON = 2026;
const SCHEDULE_CACHE_PREFIX = "fourth-down:schedule";
const SCHEDULE_CACHE_TTL_MS = 15 * 60 * 1000;
const pendingScheduleRequests = new Map();
const WEEKLY_PARLAY_LEG_COUNT = 5;
const NO_PICK_YET = "There is no saved prediction for this game yet.";
const PICKS_FAILED = "Predictions couldn't be loaded just now. Reopen the page to try again.";

export default function Predictions({ onOpen, favoriteTeam, onOpenTeam }) {
  const calendarWeek = getCalendarWeek();
  const [week, setWeek] = useState(() => calendarWeek);
  const [rows, setRows] = useState([]);
  const [filter, setFilter] = useState("all");
  const [expandedPick, setExpandedPick] = useState(null);
  const [day, setDay] = useState("all");
  const [status, setStatus] = useState("Loading predictions...");
  const [glance, setGlance] = useState(null);

  // The default displayed week follows the authoritative game lifecycle: while
  // any calendar-week game is not FINAL, the default remains the calendar week.
  // Once every calendar-week game is FINAL, the default rolls forward. Manual
  // selection still allows any week up to the calendar week.
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    // Fetch both the calendar week and the prior week so the lifecycle check can
    // hold the default on a prior week whose final game is still in progress.
    Promise.all([calendarWeek, calendarWeek - 1].filter((w) => w >= 1).map((w) =>
      fetchSchedule(SEASON, w, controller.signal).catch(() => null)))
      .then((payloads) => {
        if (!active) return;
        const games = payloads.filter(Boolean).flatMap((payload) =>
          extractScheduleGames(payload).map(mapScheduleGame));
        const defaultWeek = getDefaultWeek(games);
        if (defaultWeek !== calendarWeek) setWeek((current) => current === calendarWeek ? defaultWeek : current);
      })
      .catch(() => {});
    return () => { active = false; controller.abort(); };
  }, [calendarWeek]);

  useEffect(() => {
    if (week > calendarWeek) setWeek(calendarWeek);
  }, [week, calendarWeek]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    async function loadPredictions() {
      setStatus(`Loading Week ${week} predictions...`);
      let showingLive = false;

      // Games whose pick can no longer change (see settledRows) show at once from the last visit;
      // every other game waits for the server, so no pick is ever shown and then replaced.
      const savedView = readWeekView(SEASON, week).then((view) => {
        const saved = view?.complete ? view.rows : null;
        if (active && serverRows(saved).length && !showingLive) {
          setRows(serverRows(saved).map((row) => previewSavedPrediction(row, null)));
          setStatus(`Updating Week ${week} predictions...`);
        } else if (active && !showingLive) {
          setRows([]); // never another week's games while this week loads
        }
        return view;
      });

      // The week's predictions are asked for at once (they don't need the schedule), with the
      // fingerprint of the copy on this device: if it is still current, nothing is downloaded and
      // that copy, now confirmed, is shown.
      const sameWeek = (row) => Number(row.week) === Number(week);
      const ledgerRequest = savedView.then(async (view) => {
        const result = await fetchWeekDisplayView({ season: SEASON, week, have: view?.hash || null, signal: controller.signal });
        const rows = result.unchanged ? view?.all || [] : result.rows;
        void saveWeekView(SEASON, week, rows.filter(sameWeek), result.hash);
        return { ok: true, rows };
      }).catch((error) => ({ ok: false, error }));

      try {
        const cachedSchedule = readScheduleCache(SEASON, week);
        const [scheduleResult] = await Promise.allSettled([
          fetchSchedule(SEASON, week, controller.signal),
        ]);

        const liveSchedule =
          scheduleResult.status === "fulfilled"
            ? scheduleResult.value
            : null;

        const mergedSchedule = mergeSchedulePayloads(
          liveSchedule,
          cachedSchedule
        );

        const scheduleGames = extractScheduleGames(mergedSchedule)
          .map(mapScheduleGame)
          .filter(
            (game) =>
              game.away &&
              game.home &&
              Number(game.week) === Number(week)
          );

        if (!scheduleGames.length) {
          if (scheduleResult.status === "rejected") {
            throw scheduleResult.reason;
          }

          throw new Error(`No schedule games were returned for Week ${week}`);
        }

        if (scheduleResult.status === "fulfilled") {
          writeScheduleCache(SEASON, week, mergedSchedule);
        }

        // Odds and weather load alongside the predictions, which were asked for at the start.
        const oddsRequest = Promise.allSettled([
          scheduleGames.some((game) => !isFinalGame(game.resultGame || game))
            ? getNflOddsWithProps(controller.signal) : Promise.resolve([]),
        ]);

        // The page appears once every game's pick is known, never with some still to come: at once
        // if the last visit's copy has them all, otherwise when the server answers. Odds and weather
        // fill in after; the pick shown here is the same saved one the finished page shows.
        // Only the settled copy from the last visit: the older on-device ledger has no record of
        // when it was saved, so it can't be trusted to match the server.
        const previewLedger = serverRows((await savedView)?.rows);
        let ledger = previewLedger;
        const showPicks = (saved, missing) => {
          showingLive = true;
          setRows(scheduleGames.map((game) => {
            const row = findLedgerRow(saved, game);
            return row ? previewSavedPrediction(row, game) : buildMarketFallback(game, [], new Error(missing));
          }));
          setStatus(`Updating Week ${week} odds and weather...`);
        };
        if (active && scheduleGames.every((game) => findLedgerRow(previewLedger, game))) {
          showPicks(previewLedger, NO_PICK_YET);
        }
        let finished = false;
        ledgerRequest.then((result) => {
          if (!active || finished || result.error?.name === "AbortError") return;
          if (result.ok) showPicks(serverRows(result.rows), NO_PICK_YET);
          else showPicks(previewLedger, PICKS_FAILED);
        });

        // Weather for upcoming outdoor games comes from the server in one request (it fetches and
        // shares each forecast). Do not rely on an older saved snapshot containing weather.
        const needsWeather = scheduleGames.filter((game) =>
          !isFinalGame(game.resultGame || game) && !game.weather && game.home && game.sourceDate);
        const weatherByGame = new Map();
        try {
          const forecasts = await getGamesWeather(needsWeather.map((game) =>
            ({ home: game.home, kickoff: game.sourceDate, venue: game.venue })), controller.signal);
          needsWeather.forEach((game, index) => weatherByGame.set(game, forecasts[index] || null));
        } catch (error) {
          if (error?.name === "AbortError") throw error;
          console.warn("Weather unavailable for this week", error);
        }
        const games = scheduleGames.map((game) =>
          weatherByGame.has(game) ? { ...game, weather: weatherByGame.get(game) } : game);
        const [[oddsResult], sharedLedger] = await Promise.all([oddsRequest, ledgerRequest]);

        const oddsEvents =
          oddsResult.status === "fulfilled" &&
          Array.isArray(oddsResult.value)
            ? oddsResult.value
            : [];

        if (sharedLedger.ok) {
          ledger = serverRows(sharedLedger.rows);
        } else if (sharedLedger.error?.name === "AbortError") {
          return;
        } else {
          console.warn("Shared prediction sync failed; local cache retained", sharedLedger.error);
          ledger = previewLedger;
        }

        // One source of truth: the prediction saved on the server. A game without one shows no
        // pick (never one estimated on this device, nor the bookmakers' favourite).
        const scheduleRows = games.map((game) => {
          const saved = findLedgerRow(ledger, game);
          if (isFinalGame(game.resultGame || game) || hasFinalResult(saved)) {
            return saved ? enrichSavedPredictionWithCurrentMarket(saved, game, oddsEvents)
              : withGameResult(buildMarketFallback(game, [], new Error("No saved pre-game prediction is available")), game);
          }
          if (hasSavedPrediction(saved)) {
            return {
              ...enrichSavedPredictionWithCurrentMarket(saved, game, oddsEvents),
              kickoff: game.sourceDate || saved.kickoff,
            };
          }
          return buildMarketFallback(game, oddsEvents, new Error(sharedLedger.ok ? NO_PICK_YET : PICKS_FAILED));
        });

        const ledgerRows = ledger
          .filter((row) => Number(row.week) === Number(week))
          .map(mapLedgerPrediction);

        const generated = mergePredictionRows(scheduleRows, ledgerRows);

        if (!active) return;

        finished = true;
        setRows(generated);

        const failedCount = generated.filter(
          (row) => row.source === "full-model-error"
        ).length;

        setStatus(
          failedCount > 0 && !sharedLedger.ok ? PICKS_FAILED : failedCount > 0
            ? `${generated.length} games loaded for Week ${week}. ${failedCount} without a saved pick yet.`
            : `${generated.length} games loaded for Week ${week}`
        );
      } catch (error) {
        if (error?.name === "AbortError" || !active) return;

        console.error("Predictions loading failed", error);

        // Only games whose pick can no longer change; never an older on-device copy.
        const savedRows = serverRows((await savedView)?.rows).map(mapLedgerPrediction);
        if (!active) return;

        setRows(savedRows);
        setStatus(
          error instanceof Error
            ? `${error.message}. Showing saved predictions.`
            : "Showing saved predictions."
        );
      }
    }

    loadPredictions();

    return () => {
      active = false;
      controller.abort();
    };
  }, [week]);

  const predictions = useMemo(() => rows, [rows]);
  const weeklyParlay = useWeeklyParlay(predictions, week);
  const liveScores = useLiveScores(predictions, week);

  const filtered = filterPredictions(predictions, filter);
  const showInitialLoader = shouldShowBlockingLoader({
    loading: status.startsWith("Loading"),
    hasContent: rows.length > 0,
  });

  const recap = useMemo(() => weekRecap(predictions), [predictions]);

  if (showInitialLoader) return <FourthDownLoader />;

  const sorted = [...filtered].sort(sortPredictions);
  const days = [...new Set(sorted.map((row) => kickoffDay(row.kickoff)).filter(Boolean))];
  const featured = filter === "all" ? bestBetOfTheDay(sorted, { day }) : null;
  const visible = sorted.filter((row) => day === "all" || kickoffDay(row.kickoff) === day);
  const groups = groupByDay(visible);
  const favouriteGame = favoriteTeam
    ? predictions.find((row) => [row.awayCode, row.homeCode].map(normalizeTeamCode).includes(normalizeTeamCode(favoriteTeam)))
    : null;

  return (
    <section className="predictions-page picks-page">
      <div className="picks-heading">
        <p className="picks-kicker">Week {week} · {predictions.length} game{predictions.length === 1 ? "" : "s"}</p>
        <h1>Our picks</h1>
        <div className="picks-controls">
          <label className="picks-select">
            <span className="visually-hidden">Week</span>
            <select value={week} onChange={(event) => setWeek(Number(event.target.value))} aria-label="Week">
              {Array.from({ length: calendarWeek }, (_, index) => index + 1).map((value) => (
                <option key={value} value={value}>Week {value}</option>
              ))}
            </select>
          </label>
          <label className="picks-select">
            <span className="visually-hidden">Show</span>
            <select value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="Show">
              <option value="all">All games</option>
              <option value="completed">Completed games</option>
              <option value="agree">Agrees with the bookies</option>
              <option value="disagree">Differs from the bookies</option>
              <option value="close">Close games</option>
            </select>
          </label>
        </div>
      </div>

      {predictions.some((row) => row.modelError === PICKS_FAILED) && <p className="schedule-status" role="alert">{PICKS_FAILED}</p>}

      <LockTimeline predictions={predictions} />

      {recap && <WeekRecap recap={recap} week={week} />}

      {days.length > 1 && (
        <nav className="picks-days" aria-label="Game day">
          {["all", ...days].map((value) => (
            <button key={value} type="button" className={day === value ? "active" : ""}
              aria-pressed={day === value} onClick={() => setDay(value)}>
              {value === "all" ? "All" : value}
            </button>
          ))}
        </nav>
      )}

      {favoriteTeam && (
        <YourTeamStrip team={favoriteTeam} game={favouriteGame} onOpenTeam={onOpenTeam} />
      )}

      {featured && <FeaturedBet featured={featured} onOpen={onOpen} />}


      {sorted.length === 0 ? (
        <div className="card empty predictions-empty">
          <h2>{filter === "completed" ? "No completed games" : "No predictions available"}</h2>
          <p>{filter === "completed" ? `No games have a final result for Week ${week}.` : status}</p>
        </div>
      ) : (
        groups.map(([label, rows]) => (
          <section key={label} className="picks-day">
            <h2>{label}</h2>
            <div className="picks-list">
              {rows.map((prediction) => {
                const key = prediction.id || matchupKey(prediction.week, prediction.awayCode, prediction.homeCode);
                return (
                  <PickRow
                    key={key}
                    prediction={prediction}
                    live={liveScores.get(liveKey(prediction.awayCode, prediction.homeCode))}
                    onOpen={onOpen}
                    expanded={expandedPick === key}
                    onToggle={() => setExpandedPick((current) => (current === key ? null : key))}
                  />
                );
              })}
            </div>
          </section>
        ))
      )}

      {weeklyParlay?.status !== "none" && <WeeklyParlay parlay={weeklyParlay} week={weeklyParlay?.week} />}

      {!recap && (
      <section className="picks-glance" aria-label="This week at a glance">
        <h2>At a glance</h2>
        <div className="predictions-summary-grid">
          {GLANCE_GROUPS.map((group) => (
            <PredictionSummary key={group.key} icon={group.icon} label={group.label}
              value={glanceGames(predictions, group.key).length}
              selected={glance === group.key}
              controls="picks-glance-games"
              onSelect={() => setGlance((current) => (current === group.key ? null : group.key))} />
          ))}
        </div>
        {glance && (() => {
          const group = GLANCE_GROUPS.find((item) => item.key === glance);
          const games = [...glanceGames(predictions, glance)].sort(sortPredictions);
          return (
            <div className="picks-glance-games" id="picks-glance-games" role="region" aria-label={group.label}>
              <p>{games.length ? group.explain : group.empty}</p>
              {games.length > 0 && (
                <div className="picks-list">
                  {games.map((prediction) => {
                    const key = `glance:${prediction.id || matchupKey(prediction.week, prediction.awayCode, prediction.homeCode)}`;
                    return (
                      <PickRow key={key} prediction={prediction} onOpen={onOpen}
                        live={liveScores.get(liveKey(prediction.awayCode, prediction.homeCode))}
                        expanded={expandedPick === key}
                        onToggle={() => setExpandedPick((current) => (current === key ? null : key))} />
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}
      </section>
      )}

      <div className="schedule-status">{status}</div>

      <p className="prediction-note predictions-storage-note">
        Every pick, score and bet comes from our server, so every device shows the same thing.
        Best bets are re-checked there against current odds; predictions freeze at kickoff for grading.
      </p>
    </section>
  );
}

// The upcoming game Fourth Down is most confident about.
// The card at the top of Picks: the strongest qualified Best Bet of any market from one game
// day: today's games, or the next day that still has games to play (or the day tab chosen).
// Props only appear once Best Bets lets them qualify. If nothing qualifies, it falls back to
// our most confident winner that day and says so.
export function bestBetOfTheDay(rows, { day = "all", now = Date.now(), currentWeek = getCalendarWeek() } = {}) {
  const upcoming = rows.filter((row) => !hasFinalResult(row) && Date.parse(row.kickoff) > now)
    .sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
  if (!upcoming.length) return null;
  const dateKey = (value) => new Date(value).toDateString();
  const scope = day === "all"
    ? upcoming.filter((row) => dateKey(row.kickoff) === dateKey(upcoming[0].kickoff))
    : upcoming.filter((row) => kickoffDay(row.kickoff) === day);
  if (!scope.length) return null;
  const isToday = dateKey(scope[0].kickoff) === dateKey(now);
  const label = isToday ? "Today’s games" : `${kickoffDay(scope[0].kickoff)}’s games`;
  const bets = scope.filter((row) => Number(row.week) === Number(currentWeek)).flatMap((row) => {
    const seen = new Set();
    return [...(row.bestBets?.recommendations || []), ...(row.bestBets?.candidates || [])]
      .filter(isQualifiedBestBet)
      .filter((bet) => {
        const key = `${bet.market}|${bet.selection}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((bet) => ({ row, bet }));
  });
  const rank = (bet) => Number.isFinite(bet.score) ? bet.score : bet.edge;
  const best = bets.sort((a, b) => rank(b.bet) - rank(a.bet))[0];
  if (best) return { kind: "bet", ...best, label, isToday, games: scope.length };
  // With no qualifying bet, show the strongest pick, but never a lean (a projected tie is no
  // pick worth featuring). Nothing left means no card.
  const pick = scope.filter((row) => row.fourthDownPick && Number.isFinite(Number(row.fourthDownWinnerProbability))
    && projectedMargin(row) !== 0)
    .sort((a, b) => Number(b.fourthDownWinnerProbability) - Number(a.fourthDownWinnerProbability))[0];
  return pick ? { kind: "pick", row: pick, bet: null, label, isToday, games: scope.length } : null;
}

function kickoffDay(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString(undefined, { weekday: "long" });
}

export function groupByDay(rows) {
  const groups = new Map();
  for (const row of rows) {
    const label = kickoffDay(row.kickoff) || "Time to be confirmed";
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(row);
  }
  return [...groups.entries()];
}

function kickoffTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Kickoff TBC";
  return date.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

function pickLine(prediction) {
  const pick = normalizeTeamCode(prediction.fourthDownPick);
  if (!pick) return "No pick";
  const margin = projectedMargin(prediction);
  return margin === 0 ? `${pick} lean` : margin === 99 ? pick : `${pick} by ${margin}`;
}

function pickChance(prediction) {
  const probability = Number(prediction.fourthDownWinnerProbability);
  return Number.isFinite(probability) && prediction.fourthDownWinnerProbability !== null
    ? `${Math.round(probability * 100)}% win` : null;
}

function nickname(code) {
  return teamNickname(normalizeTeamCode(code)) || code;
}

function TeamBadge({ code, size = 38 }) {
  return (
    <span className="pick-badge" style={{ "--badge-size": `${size}px` }}>
      <TeamLogo team={normalizeTeamCode(code)} size={Math.round(size * 0.78)} />
    </span>
  );
}

function teamCardStyle(prediction) {
  const away = getTeamTheme(prediction.awayCode);
  const home = getTeamTheme(prediction.homeCode);
  return {
    "--away-primary": away["--team-primary"], "--away-secondary": away["--team-secondary"], "--away-glow": away["--team-glow"],
    "--home-primary": home["--team-primary"], "--home-secondary": home["--team-secondary"], "--home-glow": home["--team-glow"],
  };
}

export function FeaturedBet({ featured, onOpen }) {
  const { row: prediction, bet, label, isToday } = featured;
  const betTeam = bet ? resolveBetTeamCode(bet, normalizeTeamCode(prediction.awayCode), normalizeTeamCode(prediction.homeCode)) : null;
  const sideTeam = betTeam || normalizeTeamCode(prediction.fourthDownPick);
  const pickIsHome = sideTeam === normalizeTeamCode(prediction.homeCode);
  const pickIsAway = sideTeam === normalizeTeamCode(prediction.awayCode);
  const canOpen = typeof onOpen === "function" && prediction.game;
  const moneylineTeam = bet && /moneyline|head to head/i.test(String(bet.market)) &&
    [prediction.awayCode, prediction.homeCode].includes(String(bet.selection).toUpperCase()) ? String(bet.selection).toUpperCase() : null;
  const headline = moneylineTeam ? `${nickname(moneylineTeam)} to win`
    : bet ? formatFullPlayerSelection(bet.selection) : `${nickname(prediction.fourthDownPick)} to win`;
  const scopeText = isToday ? "today’s games" : label;
  const content = (
    <>
      <span className="featured-pick-watermark away" aria-hidden="true"><TeamLogo team={normalizeTeamCode(prediction.awayCode)} size={240} /></span>
      <span className="featured-pick-watermark home" aria-hidden="true"><TeamLogo team={normalizeTeamCode(prediction.homeCode)} size={240} /></span>
      <div className="featured-pick-meta">
        <span className="featured-pick-chip">{bet ? "Best bet" : "Top pick"} · {label}</span>
        <span>{kickoffTime(prediction.kickoff)}</span>
      </div>
      <div className="featured-bet-body">
        <div className="featured-bet-game">
          <span className={`featured-bet-team${pickIsAway ? " picked" : ""}`}><TeamLogo team={normalizeTeamCode(prediction.awayCode)} size={44} />{nickname(prediction.awayCode)}</span>
          <span className="featured-pick-at">at</span>
          <span className={`featured-bet-team${pickIsHome ? " picked" : ""}`}><TeamLogo team={normalizeTeamCode(prediction.homeCode)} size={44} />{nickname(prediction.homeCode)}</span>
        </div>
        <div className="featured-bet-selection">
          {bet && <small>{bet.category === "Game" ? "Game" : "Player"} · {bet.market}</small>}
          <strong>{headline}</strong>
        </div>
        {bet
          ? <span className="featured-bet-price">{formatAustralianOdds(bet.decimalOdds, bet.price)}</span>
          : pickChance(prediction) && <span className="featured-bet-price">{pickChance(prediction)}</span>}
      </div>
      {bet && (
        <div className="featured-bet-metrics">
          <span><small>Our chance</small><strong>{formatPercent(bet.modelProbability)}</strong></span>
          <span><small>Bookies’ chance</small><strong>{formatPercent(bet.marketProbability)}</strong></span>
          <span><small>Edge</small><strong>+{formatPercent(bet.edge)}</strong></span>
          {worthItText(bet) && <span><small>Worth it at</small><strong>{worthItText(bet)}</strong></span>}
        </div>
      )}
    </>
  );
  const aria = `${bet ? "Best bet" : "Top pick"} from ${scopeText}: ${headline}, ${TEAM_NAMES[prediction.awayCode] || prediction.awayCode} at ${TEAM_NAMES[prediction.homeCode] || prediction.homeCode}. Open matchup`;
  return canOpen ? (
    <button type="button" className="featured-pick featured-bet" style={teamCardStyle(prediction)} onClick={() => onOpen({ ...prediction.game, savedPrediction: prediction })} aria-label={aria}>
      {content}
    </button>
  ) : <div className="featured-pick featured-bet" style={teamCardStyle(prediction)}>{content}</div>;
}

// One game. Tapping it opens a small panel underneath with the score prediction and Best Bets;
// tapping the selected tab again opens the full matchup. Finished games show the winner's logo
// on a slanted panel at the end of the row instead of our pick.
export function PickRow({ prediction, onOpen, expanded = false, onToggle, live = null }) {
  const [tab, setTab] = useState("score");
  const isFinal = hasFinalResult(prediction);
  const winner = isFinal ? normalizeTeamCode(prediction.actualWinner) : null;
  const correct = isFinal && prediction.fourthDownPick && winner !== "TIE"
    ? normalizeTeamCode(prediction.fourthDownPick) === winner : null;
  const subtitle = isFinal
    ? ""
    : `${kickoffTime(prediction.kickoff)}${prediction.game?.venue ? ` · ${prediction.game.venue}` : ""}`;
  const canOpen = typeof onOpen === "function" && prediction.game;
  const openMatchup = () => canOpen && onOpen({ ...prediction.game, savedPrediction: prediction });
  const bestBetsAvailable = isFinal ? Boolean(prediction.bestBets) : Number(prediction.week) === Number(getCalendarWeek());
  const detailsId = `pick-details-${resultGameKey(prediction) || prediction.id}`.replace(/[^A-Za-z0-9_-]/g, "-");

  function chooseTab(next) {
    if (next === tab) openMatchup();
    else setTab(next);
  }

  return (
    <div className={`pick-item${expanded ? " expanded" : ""}`}>
      <button type="button" className={`pick-row${isFinal ? " final" : ""}`} style={teamCardStyle(prediction)}
        onClick={() => onToggle?.()} aria-expanded={expanded} aria-controls={detailsId}>
        <span className="pick-row-badges">
          <TeamBadge code={prediction.awayCode} />
          <TeamBadge code={prediction.homeCode} />
        </span>
        <span className="pick-row-copy">
          <strong>{nickname(prediction.awayCode)} at {nickname(prediction.homeCode)}</strong>
          {isFinal ? (
            <span className="pick-row-score" aria-label={`Final score ${displayScore(prediction.actualAwayScore)} to ${displayScore(prediction.actualHomeScore)}`}>
              {correct !== null && (
                <span className={correct ? "pick-row-correct" : "pick-row-missed"}
                  role="img" aria-label={correct ? "Pick correct" : "Pick missed"} title={correct ? "Pick correct" : "Pick missed"}>
                  {correct ? <CheckCircle2 size={20} aria-hidden="true" /> : <XCircle size={20} aria-hidden="true" />}
                </span>
              )}
              <span aria-hidden="true">{displayScore(prediction.actualAwayScore)}–{displayScore(prediction.actualHomeScore)}</span>
            </span>
          ) : live ? (
            <small className={`pick-row-live${live.live ? " playing" : ""}`}
              aria-label={`${live.live ? "Live score" : "Score"}: ${liveScoreText(live, prediction.awayCode, prediction.homeCode)}`}>
              {live.live && <span className="pick-row-live-tag">Live</span>}
              {liveScoreText(live, prediction.awayCode, prediction.homeCode)}
            </small>
          ) : (
            <small>
              {subtitle}
            </small>
          )}
        </span>
        {!isFinal && !live && normalizeTeamCode(prediction.fourthDownPick) && <PickStatusTag prediction={prediction} />}
        {isFinal ? (
          <span className={`pick-row-slant pick-row-winner${correct === null ? "" : correct ? " correct" : " missed"}`}
            aria-label={winner === "TIE" ? "Tied game" : `${TEAM_NAMES[winner] || winner} won${correct === null ? "" : correct ? ", our pick was correct" : ", our pick missed"}`}>
            {winner === "TIE" ? <strong>Tie</strong> : <TeamLogo team={winner} size={96} />}
          </span>
        ) : (
          <span className="pick-row-slant pick-row-upcoming"
            aria-label={normalizeTeamCode(prediction.fourthDownPick) ? `Our pick: ${pickLine(prediction)}${pickChance(prediction) ? `, ${pickChance(prediction)}` : ""}` : "No pick"}>
            {normalizeTeamCode(prediction.fourthDownPick) && <TeamLogo team={normalizeTeamCode(prediction.fourthDownPick)} size={96} />}
          </span>
        )}
      </button>

      {expanded && (
        <div className="pick-details" id={detailsId} style={teamCardStyle(prediction)}>
          <div className="pick-details-tabs" role="tablist" aria-label="Game details">
            <button type="button" role="tab" aria-selected={tab === "score"} className={tab === "score" ? "active" : ""}
              onClick={() => chooseTab("score")}>Score prediction</button>
            {bestBetsAvailable && (
              <button type="button" role="tab" aria-selected={tab === "bets"} className={tab === "bets" ? "active" : ""}
                onClick={() => chooseTab("bets")}>
                Best bets{prediction.bestBets?.qualified > 0 && <span>{prediction.bestBets.qualified}</span>}
              </button>
            )}
          </div>
          {tab === "bets" && bestBetsAvailable
            ? <BestBetsPanel bestBets={prediction.bestBets} kickoff={prediction.kickoff} awayCode={prediction.awayCode} homeCode={prediction.homeCode} pick={prediction.fourthDownPick} />
            : <PickScorePanel prediction={prediction} />}
          <TeamNewsNote prediction={prediction} />
          {canOpen && (
            <button type="button" className="pick-details-open" onClick={openMatchup}>
              Matchup <ChevronRight size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function PickScorePanel({ prediction }) {
  const isFinal = hasFinalResult(prediction);
  const away = prediction.fourthDownAwayScore;
  const home = prediction.fourthDownHomeScore;
  const hasScores = Number.isFinite(Number(away)) && Number.isFinite(Number(home)) && away !== null && home !== null;
  const chance = (value) => (Number.isFinite(Number(value)) && value !== null ? `${Math.round(Number(value) * 100)}% win` : "");
  const pick = normalizeTeamCode(prediction.fourthDownPick);
  const actualAway = Number(prediction.actualAwayScore), actualHome = Number(prediction.actualHomeScore);
  const winner = !isFinal || actualAway === actualHome ? null : actualAway > actualHome ? normalizeTeamCode(prediction.awayCode) : normalizeTeamCode(prediction.homeCode);
  // Before the game: our predicted score, with our pick highlighted. After it: the real score
  // leads, the winner is highlighted, and our prediction sits underneath.
  const team = (code, score, actual, probability) => (
    <div className={`pick-score-team${isFinal ? (winner === normalizeTeamCode(code) ? " won" : " lost") : pick === normalizeTeamCode(code) ? " picked" : ""}`}>
      <TeamBadge code={code} size={34} />
      <span>{nickname(code)}</span>
      <strong>{displayScore(isFinal ? actual : score)}</strong>
      {isFinal
        ? <span className="pick-score-predicted"><small>Predicted</small><b>{displayScore(score)}</b></span>
        : <small>{chance(probability)}</small>}
    </div>
  );
  const correct = isFinal ? completedPickLabel(prediction) : "";
  return (
    <div className={`pick-score-panel${isFinal ? " is-final" : ""}`} role="tabpanel">
      {isFinal && (
        <p className="pick-score-final-head">
          <span>Final score</span>
          <em className={/incorrect|missed/i.test(correct) ? "missed" : /correct/i.test(correct) ? "correct" : ""}>{correct.charAt(0) + correct.slice(1).toLowerCase()}</em>
        </p>
      )}
      <div className="pick-score-teams">
        {team(prediction.awayCode, away, prediction.actualAwayScore, prediction.fourthDownAwayWinProbability)}
        <span className="pick-score-dash" aria-hidden="true">–</span>
        {team(prediction.homeCode, home, prediction.actualHomeScore, prediction.fourthDownHomeWinProbability)}
      </div>
      <div className="pick-score-facts">
        <span><small>Our pick</small><strong>{pickLine(prediction)}</strong>{pickChance(prediction) && <em>{pickChance(prediction)}</em>}</span>
        <span><small>Projected total</small><strong>{hasScores ? Number(away) + Number(home) : "—"}</strong></span>
        <span><small>Bookies' pick</small><strong>{prediction.oddsPick ? normalizeTeamCode(prediction.oddsPick) : "—"}</strong></span>
      </div>
    </div>
  );
}

function YourTeamStrip({ team, game, onOpenTeam }) {
  const code = normalizeTeamCode(team);
  const opponent = game ? (normalizeTeamCode(game.awayCode) === code ? `at ${nickname(game.homeCode)}` : `vs ${nickname(game.awayCode)}`) : null;
  const detail = !game ? "No game this week"
    : hasFinalResult(game) ? `${opponent} · Final ${game.awayCode} ${displayScore(game.actualAwayScore)}–${displayScore(game.actualHomeScore)} ${game.homeCode}`
      : `${opponent} · ${kickoffTime(game.kickoff)} · ${normalizeTeamCode(game.fourthDownPick) ? `we pick ${pickLine(game)}` : game.modelError === PICKS_FAILED ? "pick didn't load" : "no pick yet"}`;
  return (
    <button type="button" className="your-team-strip" onClick={() => onOpenTeam?.(code)}
      aria-label={`Your team: ${TEAM_NAMES[code] || code}. Open team page`}>
      <TeamBadge code={code} size={44} />
      <span className="your-team-copy">
        <small>Your team</small>
        <strong>{nickname(code)}</strong>
        <span>{detail}</span>
      </span>
      <ChevronRight size={20} aria-hidden="true" />
    </button>
  );
}

function filterPredictions(predictions, filter) {
  return predictions.filter((row) => {
    if (filter === "completed") return hasFinalResult(row);
    if (filter === "agree") return row.oddsPick && row.oddsPick === row.fourthDownPick;
    if (filter === "disagree") return row.oddsPick && row.oddsPick !== row.fourthDownPick;
    if (filter === "close") return projectedMargin(row) <= 3;
    return true;
  });
}

function buildMarketFallback(game, oddsEvents, error) {
  const oddsEvent = findOddsForGame(oddsEvents, game);
  const market = getMarketExpectedScores(oddsEvent);
  const awayScore = market.away;
  const homeScore = market.home;

  return {
    id: `${Number(game.week) || 0}:${game.away}:${game.home}:${game.sourceDate || "unknown"}`,
    source: "full-model-error",
    game: { ...game, oddsEvent },
    week: Number(game.week),
    kickoff: game.sourceDate,
    awayCode: game.away,
    homeCode: game.home,
    // No prediction of ours: no pick and no score. The bookmakers' numbers stay in their own fields.
    fourthDownPick: null,
    fourthDownAwayScore: null,
    fourthDownHomeScore: null,
    oddsPick: market.pick,
    marketAwayScore: awayScore,
    marketHomeScore: homeScore,
    actualAwayScore: null,
    actualHomeScore: null,
    actualWinner: null,
    modelError: error instanceof Error ? error.message : String(error),
  };
}

export function PredictionCard({ prediction, onOpen, oddsEvent }) {
  const [activeTab, setActiveTab] = useState("prediction");
  const awayTheme = getTeamTheme(prediction.awayCode);
  const homeTheme = getTeamTheme(prediction.homeCode);
  const style = {
    "--away-primary": awayTheme["--team-primary"],
    "--away-secondary": awayTheme["--team-secondary"],
    "--away-glow": awayTheme["--team-glow"],
    "--away-watermark": awayTheme["--team-watermark"],
    "--home-primary": homeTheme["--team-primary"],
    "--home-secondary": homeTheme["--team-secondary"],
    "--home-glow": homeTheme["--team-glow"],
    "--home-watermark": homeTheme["--team-watermark"],
  };
  const agrees =
    prediction.oddsPick &&
    prediction.oddsPick === prediction.fourthDownPick;
  const isFinal = hasFinalResult(prediction);
  const awayScore = prediction.fourthDownAwayScore;
  const homeScore = prediction.fourthDownHomeScore;
  const projectedTie =
    Number(prediction.fourthDownAwayScore) ===
      Number(prediction.fourthDownHomeScore);
  const lines = bettingLines(prediction, oddsEvent);
  const currentWeek = getCalendarWeek();
  const bestBetsAvailable =
    isFinal ? Boolean(prediction.bestBets) : Number(prediction.week) === Number(currentWeek);

  return (
    <article className={`card predictions-game-card${isFinal ? " predictions-game-completed" : ""}`} style={style}
      data-game-key={resultGameKey(prediction)} data-status={isFinal ? "FINAL" : "INCOMPLETE"}>
      <span className="predictions-away-watermark" aria-hidden="true" />
      <span className="predictions-home-watermark" aria-hidden="true" />
      <span className="predictions-centre-line" aria-hidden="true" />

      <div className="game-meta predictions-game-meta">
        <span>Regular season · Week {prediction.week}</span>
        <strong>{isFinal ? "FINAL" : formatKickoff(prediction.kickoff)}</strong>
      </div>

      <div
        className="prediction-card-tabs"
        role="tablist"
        aria-label="Game card view"
        style={{ gridTemplateColumns: bestBetsAvailable ? "1fr 1fr" : "1fr" }}
      >
        <button
          type="button"
          className={activeTab === "prediction" ? "active" : ""}
          onClick={() => setActiveTab("prediction")}
          role="tab"
          aria-selected={activeTab === "prediction"}
        >
          Prediction
        </button>
        {bestBetsAvailable && (
          <button
            type="button"
            className={activeTab === "best-bets" ? "active" : ""}
            onClick={() => setActiveTab("best-bets")}
            role="tab"
            aria-selected={activeTab === "best-bets"}
          >
            {isFinal ? "Pre-game Best Bets" : "Best Bets"}
            {prediction.bestBets?.qualified > 0 && (
              <span>{prediction.bestBets.qualified}</span>
            )}
          </button>
        )}
      </div>
      {!bestBetsAvailable && (
        <p style={{ margin: "0 0 12px", opacity: 0.62, fontSize: "11px" }}>
          Best Bets are available for the current week only.
        </p>
      )}
      {isFinal && (
        <p className="predictions-historical-note">
          Completed game · Original pre-game prediction and betting information. Not actionable.
        </p>
      )}
      {activeTab === "prediction" || !bestBetsAvailable ? (
        <>
      <div className="predictions-scoreboard">
        <PredictionTeam
          code={prediction.awayCode}
          score={awayScore}
          picked={
            normalizeTeamCode(
              prediction.fourthDownPick
            ) === normalizeTeamCode(prediction.awayCode)
          }
          side="away"
        />

        <div className="predictions-score-divider">
          <small>PROJECTED</small>
          <strong>
            {displayScore(awayScore)} - {displayScore(homeScore)}
          </strong>
          {awayScore !== null && homeScore !== null && Number.isFinite(Number(awayScore)) && Number.isFinite(Number(homeScore)) &&
            <small>Projected total {Number(awayScore) + Number(homeScore)}</small>}
          <span>
            {prediction.source === "full-model-error"
                ? "NO PICK YET"
                : projectedTie
                  ? "PROJECTED TIE"
                  : projectedMargin(prediction) <= 3
                    ? "CLOSE GAME"
                    : "FOURTH DOWN"}
          </span>
        </div>

        <PredictionTeam
          code={prediction.homeCode}
          score={homeScore}
          picked={
            normalizeTeamCode(
              prediction.fourthDownPick
            ) === normalizeTeamCode(prediction.homeCode)
          }
          side="home"
        />
      </div>

      {isFinal && (
        <div className="predictions-final-result" aria-label="Final result">
          <small>FINAL</small>
          <strong>{prediction.awayCode} {displayScore(prediction.actualAwayScore)} - {prediction.homeCode} {displayScore(prediction.actualHomeScore)}</strong>
          <span>{prediction.actualWinner === "TIE" ? "Tied game" : `${TEAM_NAMES[prediction.actualWinner] || prediction.actualWinner} won`}</span>
          <small>{completedPickLabel(prediction)}</small>
        </div>
      )}

      <div
        className="predictions-game-details"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: "10px",
          margin: "14px 0",
          padding: "12px 14px",
          borderTop: "1px solid rgba(255,255,255,0.16)",
          borderBottom: "1px solid rgba(255,255,255,0.16)",
        }}
      >
        <PredictionDetail
          icon={<MapPin size={16} />}
          label="Venue"
          value={prediction.game?.venue || "Venue unavailable"}
        />
        <PredictionDetail
          icon={<CloudSun size={16} />}
          label="Weather"
          value={formatPredictionWeather(prediction.game?.weather)}
        />
        <PredictionDetail
          icon={<Wind size={16} />}
          label="Wind"
          value={formatPredictionWind(prediction.game?.weather)}
        />
      </div>

      <div className="predictions-picks-grid">
        <PickPanel
          label={projectedTie && prediction.fourthDownPick ? "Fourth Down lean" : "Fourth Down pick"}
          code={prediction.fourthDownPick}
          fallbackValue={projectedTie ? "Projected tie" : "Not available"}
          detail={
            prediction.fourthDownWinnerProbability != null
              ? `${Math.round(prediction.fourthDownWinnerProbability * 100)}% win probability`
              : projectedTie
                ? "No team has an unrounded scoring advantage"
                : prediction.modelError || null
          }
        />
        <PickPanel label="Odds makers pick" code={prediction.oddsPick} />
        <div
          className={`predictions-pick-panel ${
            prediction.oddsPick
              ? agrees
                ? "agree"
                : "disagree"
              : "unavailable"
          }`}
        >
          <small>Market comparison</small>
          <strong>
            {prediction.oddsPick
              ? agrees
                ? "Agreement"
                : projectedTie
                  ? "Market lean differs"
                  : "Disagreement"
              : "Unavailable"}
          </strong>
          <span>
            {prediction.oddsPick
              ? agrees
                ? "Both favour the same team"
                : projectedTie
                  ? "Fourth Down projects a tied score"
                  : "Fourth Down sees it differently"
              : "No current market pick"}
          </span>
        </div>
      </div>

      {lines && (
        <div className="predictions-lines-grid" aria-label="Betting lines">
          <div className="predictions-pick-panel">
            <small>Spread</small>
            <strong>{lines.spread ?? "Not available"}</strong>
            <span>{lines.spreadOther ?? "Odds makers line"}</span>
          </div>
          <div className="predictions-pick-panel">
            <small>Total points</small>
            <strong>{lines.total != null ? `O/U ${lines.total}` : "Not available"}</strong>
            <span>{lines.total != null && Number.isFinite(Number(prediction.fourthDownAwayScore) + Number(prediction.fourthDownHomeScore))
              ? `We project ${Number(prediction.fourthDownAwayScore) + Number(prediction.fourthDownHomeScore)}`
              : "Odds makers line"}</span>
          </div>
          <div className="predictions-pick-panel">
            <small>Head to head</small>
            <strong>{lines.moneyline ?? "Not available"}</strong>
            <span>{lines.moneyline ? "Win odds for each team" : "Odds makers line"}</span>
          </div>
        </div>
      )}

        </>
      ) : (
        <BestBetsPanel bestBets={prediction.bestBets} kickoff={prediction.kickoff} awayCode={prediction.awayCode} homeCode={prediction.homeCode} pick={prediction.fourthDownPick} />
      )}
      <TeamNewsNote prediction={prediction} />
      {typeof onOpen === "function" && prediction.game && (
        <button
          type="button"
          className="predictions-open-button"
          style={{
            width: "100%",
            background: "#000",
            color: "#fff",
            border: "1px solid #fff",
            borderRadius: "8px",
            padding: "11px 16px",
            fontWeight: 800,
            cursor: "pointer",
          }}
          onClick={() => onOpen({ ...prediction.game, savedPrediction: prediction })}
        >
          Open matchup
        </button>
      )}
    </article>
  );
}

// "Over 60.5 in 5 of the last 8 games": how often this line would have won recently.
export function hitRateText(bet) {
  const rate = bet?.hitRate;
  if (!rate?.games) return null;
  const under = /\bUnder\b/.test(String(bet.selection || ""));
  const hits = under ? rate.under : rate.over;
  return `Hit rate: ${under ? "under" : "over"} ${rate.line} in ${hits} of the last ${rate.games} game${rate.games === 1 ? "" : "s"}`;
}

// Linked legs from this game's Best Bets, with no combined price (see sameGameIdeas.js).
function SameGameIdea({ idea }) {
  return (
    <section className="same-game-idea" aria-label="Same-game multi idea">
      <small>SAME-GAME MULTI IDEA</small>
      <strong>Legs that tell the same story: {idea.pick} win</strong>
      <ol>
        {idea.legs.map((leg) => (
          <li key={leg.selection}>
            <span>{formatFullPlayerSelection(leg.selection)}<em>{leg.market}</em></span>
            <b>{formatAustralianOdds(leg.decimalOdds, leg.price)}</b>
          </li>
        ))}
      </ol>
      <p>These legs are linked, so bookmakers price them together for less than multiplying the prices above, and some
        won't allow the combination. Check your bookmaker's same-game multi price; there's no combined price or chance here.</p>
    </section>
  );
}

function BestBetsPanel({ bestBets, kickoff, awayCode, homeCode, pick }) {
  const idea = sameGameIdea(bestBets, { pick, awayCode, homeCode });
  const recommendations = bestBets?.recommendations || [];
  const started = Number.isFinite(new Date(kickoff || 0).getTime()) && Date.now() >= new Date(kickoff).getTime();
  return (
    <div className="best-bets-panel" role="tabpanel">
      <BestBetHighlights
        highlights={buildDisplayHighlights(bestBets)}
        awayCode={awayCode}
        homeCode={homeCode}
      />
      <AnytimeTdScorer scorer={bestBets?.anytimeTdModelPick} awayCode={awayCode} homeCode={homeCode} />
      {playerDiagnosticSummary(bestBets) && (
        <p className="best-bets-market-note">
          {playerDiagnosticSummary(bestBets)}
        </p>
      )}
      {idea && <SameGameIdea idea={idea} />}
      {!recommendations.length ? (
        <div className="best-bets-empty">
          <strong>No Best Bets</strong>
          <span>{bestBets?.message || "No markets meet the model edge and expected-value thresholds for this matchup."}</span>
        </div>
      ) : (
        <div className="best-bets-list">
          {[...recommendations]
            .sort((a, b) => {
              const aGame = a.category === "Game" ? 1 : 0;
              const bGame = b.category === "Game" ? 1 : 0;
              return aGame - bGame || Number(a.rank || 0) - Number(b.rank || 0);
            })
            .map((bet) => (
            <article className="best-bet-card" key={`${bet.market}:${bet.selection}:${bet.sportsbook}`} style={getBetTeamStyle(bet, awayCode, homeCode)}>
              <div className="best-bet-heading">
                <div>
                  <small>{bet.category} · {bet.market}</small>
                  <strong>{formatFullPlayerSelection(bet.selection)}</strong>
                  {bet.rawMarketType && (
                    <em className="best-bet-provider">Provider market: {bet.rawMarketType} · Full game</em>
                  )}
                </div>
                <span className="best-bet-price">{formatAustralianOdds(bet.decimalOdds, bet.price)}</span>
              </div>
              <div className="best-bet-metrics">
                <span><small>Model probability</small><strong>{formatPercent(bet.modelProbability)}</strong></span>
                <span><small>Market</small><strong>{formatPercent(bet.marketProbability)}</strong></span>
                <span><small>Edge</small><strong>+{formatPercent(bet.edge)}</strong></span>
                <span><small>Est. EV</small><strong>+{formatPercent(bet.expectedValue)}</strong></span>
                {worthItText(bet) && <span className="best-bet-worth"><small>Worth it at</small><strong>{worthItText(bet)}</strong></span>}
              </div>
              {hitRateText(bet) && <p className="best-bet-hit-rate">{hitRateText(bet)}</p>}
              <p>{bet.reason}</p>
              <p className="best-bet-why">
                <strong>Why it qualified:</strong> {bet.qualificationReason}
              </p>
              <small className={`best-bet-confidence ${String(bet.confidenceLevel || "Cautious").toLowerCase()}`}>
                {bet.confidenceLevel || "Cautious"} confidence
              </small>
              <small className="best-bet-risk">Risk: {bet.risk}</small>
              {bet.propModel && (
                <small className="best-bet-model-note">
                  New player-prop model, used from Week 13. Unproven: it was about break-even in testing.
                  Every prop it picks is graded on the Bet Results tab.
                </small>
              )}
              <footer>{bet.sportsbook || "Market"}{bet.updatedAt ? ` · Updated ${formatOddsTime(bet.updatedAt)}` : ""}</footer>
            </article>
))}
</div>
      )}
      <p className="best-bets-disclaimer">{CHECK_PRICE_NOTE} Model-based market comparison only. Odds can move and no outcome is guaranteed.</p>
    </div>
  );
}

function buildDisplayHighlights(bestBets) {
  const pool = [
    ...(bestBets?.recommendations || []),
    ...(bestBets?.candidates || []),
  ].filter(isQualifiedBestBet);
  const unique = [];
  const seen = new Set();
  for (const bet of pool) {
    const key = [bet.market, bet.selection, bet.sportsbook].join(":");
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(bet);
    }
  }
  if (!unique.length) return { mostLikely: null, bestValue: null };

  const playerBets = unique.filter((bet) => bet.category !== "Game");
  const likelyPool = playerBets.length ? playerBets : unique;
  const mostLikely = [...likelyPool].sort(
    (a, b) => Number(b.modelProbability || 0) - Number(a.modelProbability || 0)
  )[0] || unique[0];
  const afterLikely = unique.filter((bet) => bet !== mostLikely);
  const bestValue = [...afterLikely].sort(
    (a, b) => Number(b.expectedValue || 0) - Number(a.expectedValue || 0)
  )[0] || mostLikely;


  return {
    mostLikely: { ...mostLikely, highlightExplanation: "Highest model probability among the available markets" },
    bestValue: {
      ...bestValue,
      highlightExplanation: bestValue === mostLikely
        ? "Only available selection, reused so Best Value is never empty"
        : "Highest estimated value among the remaining available markets",
    },
  };
}

function displayBetFamily(bet) {
  if (bet?.category === "Game") return "game";
  const market = String(bet?.market || "").toLowerCase();
  if (market.includes("touchdown")) return "touchdown";
  if (market.includes("passing")) return "passing";
  if (market.includes("rushing")) return "rushing";
  if (market.includes("receiving") || market.includes("reception")) return "receiving";
  return market || "player";
}

function AnytimeTdScorer({ scorer, awayCode, homeCode }) {
  const modelPick = scorer?.source === "model-only" && scorer.modelPickEligible === true;
  const selection = scorer?.selection || "No eligible scorer projection";
  const hasPrice = usableDecimalOdds(scorer?.decimalOdds, scorer?.price) !== null;
  const priceNote = tdPriceNote(scorer);

  return (
    <article className="best-bet-card best-bet-td" style={getBetTeamStyle(scorer, awayCode, homeCode)}>
      <div className="best-bet-heading">
        <div>
          <small>Anytime TD scorer</small>
          <strong>{selection}</strong>
        </div>
        <span className="best-bet-price">
          {modelPick ? "Model pick" : "Unavailable"}
        </span>
      </div>
      <div className="best-bet-metrics three">
        <span><small>Model probability</small><strong>{scorerProbabilityLabel(scorer)}</strong></span>
        <span><small>Confidence</small><strong>{scorer?.confidenceLevel || "Cautious"}{modelPick ? ` · Role ${(scorer.roleConfidence * 100).toFixed(0)}%` : ""}</strong></span>
        <span><small>Price</small><strong>{hasPrice ? `${formatAustralianOdds(scorer.decimalOdds, scorer.price)}${scorer.sportsbook ? ` · ${bookName(scorer.sportsbook)}` : ""}` : "Unavailable"}</strong></span>
      </div>
      <p>{scorer?.explanation || "Player touchdown projections are unavailable."}</p>
      {priceNote && <p className="best-bet-td-price">{priceNote}</p>}
      {scorer?.qualificationReason && (
        <p className="best-bet-why">
          <strong>Why this scorer:</strong> {scorer.qualificationReason}
        </p>
      )}
      <small className="best-bet-risk">Risk: {scorer?.risk || "Touchdowns are high-variance events."}</small>
    </article>
  );
}

const BOOK_NAMES = { fanduel: "FanDuel", draftkings: "DraftKings", betmgm: "BetMGM", caesars: "Caesars",
  espnbet: "ESPN BET", bovada: "Bovada", unibet: "Unibet", pointsbet: "PointsBet", williamhill: "William Hill" };
function bookName(key) {
  return BOOK_NAMES[String(key || "").toLowerCase().replace(/[^a-z0-9]/g, "")] || key;
}

// The model's TD pick next to what the bookies think. The price never chooses the player, and
// no value verdict is drawn: TD probabilities aren't yet calibrated against the market.
export function tdPriceNote(scorer) {
  const decimal = usableDecimalOdds(scorer?.decimalOdds, scorer?.price);
  const model = Number(scorer?.modelProbability);
  if (decimal === null || !Number.isFinite(model) || scorer?.source !== "model-only") return null;
  const implied = 1 / decimal;
  return `Bookies’ chance: ${Math.round(implied * 100)}% (best price ${formatAustralianOdds(scorer.decimalOdds, scorer.price)}${scorer.sportsbook ? ` at ${bookName(scorer.sportsbook)}` : ""}). Our model: ${Math.round(model * 100)}%. US bookmaker prices, updated once a day.`;
}

function BestBetHighlights({ highlights, awayCode, homeCode }) {
  const items = [
    ["Most likely", highlights?.mostLikely],
    ["Best value", highlights?.bestValue],
  ];
  return (
    <div className="best-bet-highlights">
      {items.map(([label, bet]) => (
        <div className={`best-bet-highlight best-bet-highlight-${label.toLowerCase().replace(/\s+/g, "-")}`} key={label} style={bet ? getBetTeamStyle(bet, awayCode, homeCode) : undefined}>
          <small>{label}</small>
          {bet ? (
            <>
              <strong>{formatFullPlayerSelection(bet.selection)}</strong>
              <span>{formatAustralianOdds(bet.decimalOdds, bet.price)}{worthItText(bet) ? ` (worth it at ${worthItText(bet)})` : ""} · Model probability {formatPercent(bet.modelProbability)}</span>
              <p>{bet.highlightExplanation}</p>

            </>
          ) : (
            <>
              <strong>None qualified</strong>
              <span>No qualifying selection</span>
            </>
          )}
        </div>
      ))}
    </div>
  );
}

const BET_TEAM_COLOURS = {
  ARI: ["#97233F", "#000000"], ATL: ["#A71930", "#000000"], BAL: ["#241773", "#000000"],
  BUF: ["#00338D", "#C60C30"], CAR: ["#0085CA", "#101820"], CHI: ["#0B162A", "#C83803"],
  CIN: ["#FB4F14", "#000000"], CLE: ["#311D00", "#FF3C00"], DAL: ["#041E42", "#869397"],
  DEN: ["#FB4F14", "#002244"], DET: ["#0076B6", "#B0B7BC"], GB: ["#203731", "#FFB612"],
  HOU: ["#03202F", "#A71930"], IND: ["#002C5F", "#A2AAAD"], JAX: ["#006778", "#D7A22A"],
  KC: ["#E31837", "#FFB81C"], LV: ["#000000", "#A5ACAF"], LAC: ["#0080C6", "#FFC20E"],
  LAR: ["#003594", "#FFA300"], MIA: ["#008E97", "#FC4C02"], MIN: ["#4F2683", "#FFC62F"],
  NE: ["#002244", "#C60C30"], NO: ["#D3BC8D", "#101820"], NYG: ["#0B2265", "#A71930"],
  NYJ: ["#125740", "#000000"], PHI: ["#004C54", "#A5ACAF"], PIT: ["#101820", "#FFB612"],
  SF: ["#AA0000", "#B3995D"], SEA: ["#002244", "#69BE28"], TB: ["#D50A0A", "#34302B"],
  TEN: ["#0C2340", "#4B92DB"], WSH: ["#5A1414", "#FFB612"],
};

function getBetTeamStyle(bet, awayCode, homeCode) {
  const teamCode = resolveBetTeamCode(bet, awayCode, homeCode);
  const colours = BET_TEAM_COLOURS[teamCode];
  if (!colours) return undefined;
  // A thin stripe in the team's colour; the card itself stays on the dark surface so text is easy to read.
  return { "--bet-team": getTeamTheme(teamCode)["--team-glow"] };
}

function resolveBetTeamCode(bet, awayCode, homeCode) {
  const direct = normalizeTeamCode(bet?.team || bet?.teamCode || bet?.teamAbbreviation);
  if (BET_TEAM_COLOURS[direct]) return direct;

  const playerName = extractPlayerNameFromSelection(bet?.selection);
  if (playerName) {
    const rating = getPlayerRating(playerName);
    const ratedTeam = normalizeTeamCode(rating?.team);
    if (BET_TEAM_COLOURS[ratedTeam]) return ratedTeam;
  }

  const selection = String(bet?.selection || "").toUpperCase();
  const away = normalizeTeamCode(awayCode);
  const home = normalizeTeamCode(homeCode);
  if (away && selection.includes(away)) return away;
  if (home && selection.includes(home)) return home;
  return null;
}

function extractPlayerNameFromSelection(selection) {
  return String(selection || "")
    .replace(/\s+(?:anytime TD|over|under)\b.*$/i, "")
    .trim();
}

function formatFullPlayerSelection(value) {
  const text = String(value || "");
  const suffixMatch = text.match(/(\s+(?:anytime TD|over|under)\b.*)$/i);
  const suffix = suffixMatch?.[1] || "";
  const playerName = suffix ? text.slice(0, -suffix.length).trim() : text.trim();
  const resolved = resolveFullPlayerName(playerName);
  return `${resolved || playerName}${suffix}`;
}

function formatPercent(value) { return `${(Number(value || 0) * 100).toFixed(1)}%`; }
function formatOddsTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "recently" : date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function PredictionTeam({ code, score, picked, side }) {
  return (
    <div
      className={`predictions-team predictions-team-${side}${
        picked ? " picked" : ""
      }`}
    >
      <span className="predictions-logo-stage">
        <TeamLogo team={code} size={108} />
      </span>
      <strong>{teamName(code)}</strong>
      <small
        className={`predictions-home-away-tag predictions-home-away-tag-${side}`}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          marginTop: "4px",
          padding: "3px 9px",
          borderRadius: "999px",
          background: "rgba(0,0,0,0.62)",
          border: "1px solid rgba(255,255,255,0.2)",
          color: "#fff",
          fontWeight: 800,
          letterSpacing: "0.08em",
          textTransform: "uppercase",
        }}
      >
        {side === "away" ? "Away" : "Home"}
      </small>
      <span className="predictions-team-score">{displayScore(score)}</span>
      {picked && <span className="predictions-pick-pill">PICK</span>}
    </div>
  );
}

// The odds makers' spread, total and head-to-head prices: live when this game's
// odds are loaded, otherwise the lines saved with the prediction.
function bettingLines(prediction, oddsEvent) {
  const event = oddsEvent || prediction.game?.oddsEvent;
  const live = event ? getCoreMarket(event) : {};
  const homeSpread = finiteNumberOrNull(live.homeSpread ?? prediction.marketSpread);
  const total = finiteNumberOrNull(live.total ?? prediction.marketGameTotal);
  const awayPrice = finiteNumberOrNull(live.awayPrice ?? prediction.marketAwayPrice);
  const homePrice = finiteNumberOrNull(live.homePrice ?? prediction.marketHomePrice);
  if (homeSpread === null && total === null && (awayPrice === null || homePrice === null)) return null;
  const away = prediction.awayCode, home = prediction.homeCode;
  let spread = null, spreadOther = null;
  if (homeSpread === 0) spread = "Pick'em";
  else if (homeSpread !== null) {
    const points = Math.abs(homeSpread);
    const [favourite, underdog] = homeSpread < 0 ? [home, away] : [away, home];
    spread = `${favourite} -${points}`;
    spreadOther = `${underdog} +${points}`;
  }
  const moneyline = awayPrice !== null && homePrice !== null
    ? `${away} ${formatAustralianOdds(awayPrice)} · ${home} ${formatAustralianOdds(homePrice)}`
    : null;
  return { spread, spreadOther, total, moneyline };
}

function PickPanel({ label, code, detail, fallbackValue = "Not available" }) {
  return (
    <div className="predictions-pick-panel">
      <small>{label}</small>
      <strong>{code ? teamName(code) : fallbackValue}</strong>
      <span>{detail || code || "No saved pick"}</span>
    </div>
  );
}

function PredictionDetail({ icon, label, value }) {
  return (
    <div
      className="predictions-game-detail"
      style={{ display: "flex", alignItems: "center", gap: "9px", minWidth: 0 }}
    >
      <span aria-hidden="true" style={{ display: "inline-flex", color: "#ff8a00" }}>
        {icon}
      </span>
      <div style={{ minWidth: 0 }}>
        <small style={{ display: "block", opacity: 0.72 }}>{label}</small>
        <strong style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis" }}>
          {value}
        </strong>
      </div>
    </div>
  );
}

function formatPredictionWeather(weather) {
  if (!weather) return "Forecast unavailable";
  const temperature = finiteNumberOrNull(
    weather.temperature ?? weather.temperatureC ?? weather.temp_c
  );
  const condition =
    weather.condition || weather.description || weather.summary || weather.weather || null;
  const parts = [];
  if (temperature !== null) parts.push(`${Math.round(temperature)}°C`);
  if (condition) parts.push(String(condition));
  return parts.length ? parts.join(" · ") : "Forecast unavailable";
}

function formatPredictionWind(weather) {
  if (!weather) return "Wind unavailable";
  const speed = finiteNumberOrNull(
    weather.windKph ?? weather.wind_kph ?? weather.windSpeedKph ?? weather.windSpeed
  );
  const direction = weather.windDirection || weather.wind_dir || null;
  if (speed === null && !direction) return "Wind unavailable";
  return [speed === null ? null : `${Math.round(speed)} km/h`, direction]
    .filter(Boolean)
    .join(" · ");
}

// The Multi for the week being viewed: the live one for the current week, otherwise
// that week's locked Multi, or { status: "none" } when that week never had one.
function useWeeklyParlay(predictions, week) {
  const [response, setResponse] = useState(null);
  useEffect(() => {
    let active = true;
    let controller;
    setResponse(null);
    const get = async (url) => {
      const result = await fetch(url, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (!result.ok) throw new Error(`Weekly Best Multi request failed (${result.status})`);
      return result.json();
    };
    const load = async () => {
      controller?.abort();
      controller = new AbortController();
      try {
        const current = await get("/api/weekly-multi/current");
        let payload = current;
        if (Number(current?.week) !== Number(week)) {
          const forWeek = await get(`/api/weekly-multi/current?season=${SEASON}&week=${week}`);
          payload = forWeek?.record || current?.week != null || Number(week) !== getCalendarWeek()
            ? forWeek : current;
        }
        if (active) setResponse(payload);
      } catch (error) {
        if (error?.name !== "AbortError" && active) setResponse({ status: "unavailable", error: error.message });
      }
    };
    load();
    const timer = window.setInterval(load, 60000);
    return () => {
      active = false;
      controller?.abort();
      window.clearInterval(timer);
    };
  }, [week]);

  return useMemo(() => {
    const record = response?.record;
    if (!record) return {
      week: response?.week,
      legs: [],
      decimalOdds: null,
      modelProbability: null,
      modelProbabilityThreshold: null,
      complete: false,
      locked: false,
      status: response?.status || "loading",
      placeholder: response?.placeholder === true || response?.status === "before lock",
      reason: response?.reason || response?.message || response?.error || null,
      lockAt: response?.lockAt || null,
    };
    const legs = (record.legs || []).map((leg, legIndex) => ({
      ...leg,
      matchupKey: matchupKey(record.week, leg.awayCode, leg.homeCode),
      result: "pending",
      serverResult: response.legResults?.[legIndex] ?? null,
    }));
    const parlay = {
      ...record,
      week: record.week,
      legs,
      decimalOdds: combinedDecimalOdds(legs),
      modelProbability: legs.length ? legs.reduce((total, leg) => total * Number(leg.modelProbability || 0), 1) : null,
      modelProbabilityThreshold: Number(record.model_probability_threshold),
      complete: !record.partial && legs.length === WEEKLY_PARLAY_LEG_COUNT,
      locked: true,
      status: response.status,
      placeholder: false,
      reason: record.reason || null,
    };
    return gradeLockedWeeklyParlay(parlay, [...readPredictionLedger(), ...(predictions || [])]);
  }, [response, predictions]);
}

function gradeLockedWeeklyParlay(parlay, predictions) {
  const rows = new Map((predictions || []).map((row) => [matchupKey(row.week, row.awayCode, row.homeCode), row]));
  return { ...parlay, legs: (parlay.legs || []).map((leg) => ({ ...leg, result: gradeWeeklyParlayLeg(leg, rows.get(leg.matchupKey)) })) };
}
function gradeWeeklyParlayLeg(leg, prediction) {
  // Player-prop and Anytime TD legs are settled server-side from final player stats.
  if (["won", "lost", "push"].includes(leg.serverResult)) return leg.serverResult;
  const explicit = String(leg.result || leg.status || leg.outcome || "").toLowerCase();
  if (["won", "win", "success", "successful", "hit"].includes(explicit)) return "won";
  if (["lost", "loss", "failed", "fail", "miss"].includes(explicit)) return "lost";
  if (!hasFinalResult(prediction)) return "pending";
  const awayScore = Number(prediction.actualAwayScore);
  const homeScore = Number(prediction.actualHomeScore);
  const market = String(leg.market || "").toLowerCase();
  const selection = String(leg.selection || "").toLowerCase();
  const line = Number(leg.line ?? leg.point ?? leg.handicap);
  if (market.includes("total") || selection.startsWith("over") || selection.startsWith("under")) {
    if (!Number.isFinite(line)) return "pending";
    const total = awayScore + homeScore;
    if (selection.includes("over")) return total > line ? "won" : total < line ? "lost" : "push";
    if (selection.includes("under")) return total < line ? "won" : total > line ? "lost" : "push";
  }
  const team = resolveSelectedTeam(leg);
  if (!team) return "pending";
  const selected = team === normalizeTeamCode(prediction.awayCode) ? awayScore : homeScore;
  const opponent = team === normalizeTeamCode(prediction.awayCode) ? homeScore : awayScore;
  if (market.includes("spread")) {
    if (!Number.isFinite(line)) return "pending";
    return selected + line > opponent ? "won" : selected + line < opponent ? "lost" : "push";
  }
  if (market.includes("moneyline") || market.includes("winner") || leg.category === "Game") return selected > opponent ? "won" : "lost";
  return "pending";
}
function resolveSelectedTeam(leg) {
  const direct = normalizeTeamCode(leg.team || leg.teamCode || leg.teamAbbreviation);
  if ([normalizeTeamCode(leg.awayCode), normalizeTeamCode(leg.homeCode)].includes(direct)) return direct;
  const selection = String(leg.selection || "").toUpperCase();
  if (selection.includes(normalizeTeamCode(leg.awayCode))) return normalizeTeamCode(leg.awayCode);
  if (selection.includes(normalizeTeamCode(leg.homeCode))) return normalizeTeamCode(leg.homeCode);
  return null;
}

// Away and home team of a Multi leg; older locked legs only carry "SEA at SF".
function multiLegTeams(bet) {
  const [matchAway, matchHome] = String(bet?.matchup || "").split(/\s+at\s+/i);
  const away = normalizeTeamCode(bet?.awayCode || matchAway);
  const home = normalizeTeamCode(bet?.homeCode || matchHome);
  return { away: TEAM_NAMES[away] ? away : null, home: TEAM_NAMES[home] ? home : null };
}

function getDecimalOddsValue(bet) {
  return usableDecimalOdds(bet?.decimalOdds, bet?.price);
}

export function WeeklyParlay({ parlay, week }) {
  const legs = parlay?.legs || [];
  const statusLabels = [
    parlay?.generated_late ? "Generated late" : null,
    parlay?.partial ? "Partial" : parlay?.locked ? "Locked multi" : null,
    parlay?.partial && legs.length === 0 ? "No legs available" : null,
  ].filter(Boolean);
  return (
    <section
      className="card weekly-parlay-card"
      style={{
        position: "relative",
        marginBottom: "22px",
        padding: "22px",
        border: 0,
        borderRadius: "28px",
        background: "var(--fd-surface)",
        boxShadow: "none",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(0, 1fr) auto",
          alignItems: "start",
          gap: "24px",
          marginBottom: "20px",
        }}
      >
        <div style={{ minWidth: 0 }}>
          {week ? <span className="eyebrow">WEEK {week}</span> : null}
          <h2 style={{ margin: "7px 0 5px", fontSize: "clamp(1.3rem, 2.5vw, 1.75rem)" }}>
            Weekly Best Multi
          </h2>
          {parlay?.placeholder ? (
            <p style={{ margin: "8px 0", color: "rgba(255,255,255,.72)", fontSize: "12px" }}>
              This week's multi will appear here once it's ready.
            </p>
          ) : statusLabels.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "8px" }}>
              {statusLabels.map((label) => (
                <strong key={label} style={{ color: label === "Partial" || label === "No legs available" ? "#ffd166" : "var(--accent)", fontSize: "11px", textTransform: "uppercase" }}>
                  {label}
                </strong>
              ))}
            </div>
          )}
          {parlay?.status === "not ready" ? (
            <p style={{ margin: 0, color: "rgba(255,255,255,.64)", fontSize: "12px" }}>
              {parlay.reason || "Weekly Best Multi is not ready yet. Please check back later."}
            </p>
          ) : null}
          {parlay?.reason && parlay?.status !== "not ready" && (
            <p className="prediction-note">{parlay.reason}</p>
          )}
        </div>

        {parlay?.locked && <div
          style={{
            minWidth: "150px",
            padding: "13px 15px",
            border: "1px solid color-mix(in srgb, var(--accent) 24%, transparent)",
            borderRadius: "13px",
            background: "color-mix(in srgb, var(--accent) 6.5%, transparent)",
            textAlign: "right",
          }}
        >
          <small style={{ display: "block", color: "rgba(255,255,255,.58)", fontSize: "9px", fontWeight: 800, letterSpacing: ".08em" }}>
            COMBINED ODDS
          </small>
          <strong style={{ display: "block", marginTop: "3px", color: "var(--accent)", fontSize: "1.55rem", lineHeight: 1.05 }}>
            {Number.isFinite(parlay?.decimalOdds) && parlay.decimalOdds > 1 ? `$${parlay.decimalOdds.toFixed(2)}` : "Pending"}
          </strong>
          {parlay?.modelProbability !== null && parlay?.modelProbability !== undefined && (
            <span style={{ display: "block", marginTop: "6px", color: "rgba(255,255,255,.55)", fontSize: "9px" }}>
              {formatPercent(parlay.modelProbability)} chance to land
            </span>
          )}
          {multiWorthItPrice(legs) && (
            <span style={{ display: "block", marginTop: "3px", color: "rgba(255,255,255,.72)", fontSize: "10px", fontWeight: 700 }}>
              Worth it at ${multiWorthItPrice(legs).toFixed(2)} or better
            </span>
          )}
        </div>}
      </div>

      {legs.length ? (
        <div style={{ display: "grid", gap: "11px" }}>
          {legs.map((bet, index) => {
            const result = bet.result || "pending";
            const codes = multiLegTeams(bet);
            const team = resolveBetTeamCode(bet, codes.away, codes.home);
            return (
            <article
              key={`${bet.market}:${bet.selection}:${bet.sportsbook}`}
              className={`multi-leg ${result}`}
              style={teamCardStyle({ awayCode: codes.away, homeCode: codes.home })}
            >
              <span className="multi-leg-status">
                {result === "won" ? (
                  <CheckCircle2 size={28} strokeWidth={2.6} aria-label="Successful leg" />
                ) : result === "lost" ? (
                  <XCircle size={28} strokeWidth={2.6} aria-label="Failed leg" />
                ) : (
                  index + 1
                )}
              </span>
              {codes.away && codes.home && (
                <span className="pick-row-badges multi-leg-badges" aria-hidden="true">
                  <TeamBadge code={codes.away} />
                  <TeamBadge code={codes.home} />
                </span>
              )}
              <span className="multi-leg-copy">
                <strong>{formatFullPlayerSelection(bet.selection)}</strong>
                <small>
                  {codes.away && codes.home ? `${nickname(codes.away)} at ${nickname(codes.home)}` : bet.matchup} · {bet.market}
                  {bet.sportsbook ? ` · ${bet.sportsbook}` : ""}
                </small>
                {result !== "pending" && (
                  <em>{result === "won" ? "Successful" : result === "lost" ? "Failed" : "Push"}</em>
                )}
              </span>
              <strong className="multi-leg-price">{formatAustralianOdds(bet.decimalOdds, bet.price)}</strong>
              <span className={`pick-row-slant multi-leg-slant${result === "won" ? " pick-row-winner correct" : result === "lost" ? " pick-row-winner missed" : ""}`} aria-hidden="true">
                {team ? <TeamLogo team={team} size={96} />
                  : /^(over|under)\b/i.test(String(bet.selection || "")) ? <strong>{/^over/i.test(bet.selection) ? "Over" : "Under"}</strong> : null}
              </span>
            </article>
);
})}
        </div>
      ) : (
        <div style={{ padding: "22px", border: "1px dashed rgba(255,255,255,.14)", borderRadius: "12px", color: "rgba(255,255,255,.6)", textAlign: "center" }}>
          {parlay?.locked && parlay?.partial
            ? "No legs available"
            : parlay?.placeholder
              ? "Weekly Best Multi locks as soon as complete valid inputs are available."
              : parlay?.locked
                ? "Locked multi has no legs"
                : parlay?.status === "loading"
                  ? "Loading the shared Weekly Best Multi..."
                  : parlay?.status === "unavailable"
                    ? "Weekly Best Multi is temporarily unavailable."
                    : parlay?.status === "not ready"
                      ? "Weekly Best Multi is not ready yet. Please check back later."
                    : parlay?.status === "missed"
                      ? "No Weekly Best Multi was locked for this week."
                      : "Weekly Best Multi locks as soon as complete valid inputs are available."}
        </div>
      )}

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "8px",
          marginTop: "15px",
          color: "rgba(255,255,255,.44)",
          fontSize: "9px",
        }}
      >
        <span>{CHECK_PRICE_NOTE} Legs are chosen with the team news available when the Multi locks; players ruled out after that aren't reflected. Same-game and correlated legs may not be accepted by every sportsbook.</span>
        {legs.length > 0 && !parlay.complete && (
          <strong style={{ color: "#ffd166" }}>{legs.length} of {WEEKLY_PARLAY_LEG_COUNT} selections available</strong>
        )}
      </div>

    </section>
  );
}

function getBetAccentColour(bet, awayCode, homeCode) {
  const teamCode = resolveBetTeamCode(bet, awayCode, homeCode);
  return BET_TEAM_COLOURS[teamCode]?.[1] || BET_TEAM_COLOURS[teamCode]?.[0] || "var(--accent)";
}

// The "At a glance" groups. Each pill opens the games it counts.
const GLANCE_GROUPS = [
  { key: "to-play", label: "Still to play", icon: <Swords size={20} />,
    explain: "Games this week that haven't finished yet.", empty: "Every game this week has finished." },
  { key: "agree", label: "Agree with the bookies", icon: <CheckCircle2 size={20} />,
    explain: "Games where our pick is also the bookmakers' favourite.", empty: "No games where we agree with the bookmakers yet." },
  { key: "differ", label: "Differ from the bookies", icon: <CircleHelp size={20} />,
    explain: "Games where our pick is not the bookmakers' favourite.", empty: "No games where we differ from the bookmakers." },
  { key: "close", label: "Close games", icon: <CircleHelp size={20} />,
    explain: "Games we expect to be decided by 3 points or fewer.", empty: "No games projected within 3 points." },
];

function PredictionSummary({ icon, label, value, selected = false, onSelect, controls }) {
  return (
    <button type="button" className={`card predictions-summary-card${selected ? " selected" : ""}`}
      aria-expanded={selected} aria-controls={selected ? controls : undefined} onClick={onSelect}>
      <span className="predictions-summary-icon">{icon}</span>
      <div>
        <small>{label}</small>
        <strong>{value}</strong>
      </div>
    </button>
  );
}

// Before odds arrive: the saved prediction as the server last checked it. Its bets are not
// re-checked against odds the page doesn't have yet, which would hide them all for a moment.
function previewSavedPrediction(saved, game) {
  if (!game) return mapLedgerPrediction(saved);
  const resolved = withGameResult(saved, game);
  const display = mapLedgerPrediction(resolved);
  if (hasFinalResult(resolved)) return { ...display, game: { ...game, ...saved.game } };
  return {
    ...display,
    game: {
      ...game,
      weather: game.weather || saved?.game?.weather || saved?.dataQuality?.weather || saved?.weather || null,
      oddsEvent: saved?.game?.oddsEvent || null,
    },
  };
}

function enrichSavedPredictionWithCurrentMarket(saved, game, oddsEvents) {
  const resolved = withGameResult(saved, game);
  const display = mapLedgerPrediction(resolved);
  if (hasFinalResult(resolved)) return {
    ...display, game: { ...game, ...saved.game },
  };
  // Best bets are shown exactly as the server checked them against current odds; they are not
  // re-checked here, so every device shows the same bets.
  const oddsEvent = findOddsForGame(oddsEvents, game);
  const market = getCoreMarket(oddsEvent);
  const hasMarket = market.away !== null && market.home !== null;
  const oddsPick = market.pick || (hasMarket
    ? market.away > market.home
      ? game.away
      : market.home > market.away
        ? game.home
        : null
    : saved.oddsPick || null);
  const storedWeather =
    saved?.game?.weather ||
    saved?.dataQuality?.weather ||
    saved?.weather ||
    null;
  return {
    ...display,
    oddsPick,
    marketAwayScore: hasMarket ? market.away : saved.marketAwayScore,
    marketHomeScore: hasMarket ? market.home : saved.marketHomeScore,
    marketGameTotal: market.total ?? saved.marketGameTotal,
    marketSpread: market.homeSpread ?? saved.marketSpread,
    marketAwayPrice: market.awayPrice ?? saved.marketAwayPrice,
    marketHomePrice: market.homePrice ?? saved.marketHomePrice,
    game: {
      ...game,
      weather: game.weather || storedWeather,
      oddsEvent,
    },
  };
}

// Rows from the server's ledger (and the fixed early-season backfill), not ones this device made.
function serverRows(rows) {
  return (rows || []).filter((row) => row?.shared === true || row?.authoritative === true || row?.backfilled === true);
}

function findLedgerRow(ledger, game) {
  const key = resultGameKey(game);
  return key ? ledger.find((row) => resultGameKey(row) === key) : undefined;
}

function hasClearPlayerPropLabels(saved) {
  const bestBets =
    saved?.bestBets ||
    saved?.dataQuality?.bestBetsPayload ||
    (typeof saved?.dataQuality?.bestBets === "object"
      ? saved.dataQuality.bestBets
      : null);
  const bets = [
    ...(bestBets?.recommendations || []),
    bestBets?.highlights?.mostLikely,
    bestBets?.highlights?.bestValue,
    bestBets?.anytimeTdScorer,
  ].filter(Boolean);

  return bets.every((bet) => {
    if (bet.category === "Game") return true;
    const market = String(bet.market || "").toLowerCase();
    const selection = String(bet.selection || "").toLowerCase();
    const providerMarket = String(bet.rawMarketType || "").toLowerCase().replace(/[\s-]+/g, "_");
    const period = String(bet.period || "full_game").toLowerCase().replace(/[\s-]+/g, "_");
    if (isPeriodOrAlternateProp(providerMarket) || isPeriodOrAlternateProp(period)) return false;
    if (market.includes("touchdown")) return selection.includes("touchdown") || selection.includes("anytime td");

    const expectedUnit = market.includes("receiving yards")
      ? "receiving yards"
      : market.includes("rushing yards")
        ? "rushing yards"
        : market.includes("passing yards")
          ? "passing yards"
          : market.includes("receptions")
            ? "receptions"
            : market.includes("attempts")
              ? "attempts"
              : market.includes("completions")
                ? "completions"
                : null;

    const line = Number(bet.line);
    return Boolean(
      expectedUnit &&
      selection.includes(expectedUnit) &&
      isPlausibleDisplayedPropLine(market, line)
    );
  });
}

function isPeriodOrAlternateProp(value) {
  return [
    "1st_half", "first_half", "firsthalf", "1h_", "_1h",
    "2nd_half", "second_half", "secondhalf", "2h_", "_2h",
    "1st_quarter", "first_quarter", "q1", "quarter_1",
    "2nd_quarter", "second_quarter", "q2", "quarter_2",
    "3rd_quarter", "third_quarter", "q3", "quarter_3",
    "4th_quarter", "fourth_quarter", "q4", "quarter_4",
    "alternate", "alt_line", "alternative",
  ].some((marker) => String(value || "").includes(marker));
}

function isPlausibleDisplayedPropLine(market, line) {
  if (market.includes("touchdown")) return true;
  if (!Number.isFinite(line) || line < 0) return false;
  if (market.includes("passing yards")) return line >= 150 && line <= 400;
  if (market.includes("passing attempts")) return line >= 10.5 && line <= 60.5;
  if (market.includes("passing touchdowns")) return line >= 0.5 && line <= 5.5;
  if (market.includes("completions")) return line >= 5.5 && line <= 45.5;
  if (market.includes("rush + receiving yards")) return line >= 4.5 && line <= 220.5;
  if (market.includes("rushing yards")) return line >= 5.5 && line <= 160.5;
  if (market.includes("rushing attempts")) return line >= 0.5 && line <= 35.5;
  if (market.includes("receiving yards")) return line >= 15.5 && line <= 160.5;
  if (market.includes("receptions")) return line >= 0.5 && line <= 10.5;
  return false;
}

function hasSavedPrediction(row) {
  return Boolean(
    row &&
      Number.isFinite(Number(row.fourthDownAwayScore)) &&
      Number.isFinite(Number(row.fourthDownHomeScore))
  );
}

function mapLedgerPrediction(row) {
  // A list row from the server is display-ready: its TD pick and explanation were worked out there.
  if (row.listView) return { ...row, awayCode: normalizeTeamCode(row.awayCode), homeCode: normalizeTeamCode(row.homeCode) };
  const bestBets = row.bestBets || row.dataQuality?.bestBetsPayload ||
    (typeof row.dataQuality?.bestBets === "object" ? row.dataQuality.bestBets : null);
  return {
    ...row,
    // The TD pick is the server's, chosen when it checked the bets. Older saved predictions made
    // before it was stored get it from their own saved projections (no live odds), so it is the
    // same on every device. Only an expired price is hidden.
    bestBets: hasFinalResult(row) ? bestBets : bestBets ? { ...bestBets,
      anytimeTdModelPick: bestBets.anytimeTdModelPick ?? selectTdModelPick({
        game: row, playerProjections: row.playerProjections, personnelViews: row.personnelViews,
      }),
      anytimeTdScorer: tdBettingDisplay(
      bestBets.anytimeTdScorer, new Date(), { ...row, bestBets }
    ) } : null,
    awayCode: normalizeTeamCode(row.awayCode),
    homeCode: normalizeTeamCode(row.homeCode),
  };
}

function mergePredictionRows(scheduleRows, ledgerRows) {
  const merged = new Map();

  for (const row of scheduleRows) {
    if (!row) continue;
    merged.set(matchupKey(row.week, row.awayCode, row.homeCode), row);
  }

  for (const row of ledgerRows) {
    if (!row) continue;
    const key = matchupKey(row.week, row.awayCode, row.homeCode);
    const existing = merged.get(key);

    if (hasFinalResult(row) || !existing) {
      merged.set(key, {
        ...existing,
        ...row,
        game: row.game || existing?.game || null,
      });
    }
  }

  return [...merged.values()].filter(Boolean).sort(sortPredictions);
}

// Live scores from our own server while a game on the page is under way. Display only: saved
// picks and results come from the saved predictions. Polls every minute while the tab is open.
const LIVE_POLL_MS = 60_000;
function useLiveScores(rows, week) {
  const [scores, setScores] = useState(() => ({ week: null, map: EMPTY_LIVE }));
  const [clock, setClock] = useState(() => Date.now());
  const wanted = needsLiveScores(rows, clock);

  // Re-check once a minute, so polling starts at kickoff without a reload.
  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), LIVE_POLL_MS);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!wanted) return undefined;
    let active = true;
    let timer = null;
    const controller = new AbortController();
    async function load() {
      clearTimeout(timer);
      if (document.visibilityState !== "hidden") {
        try {
          const params = new URLSearchParams({ season: String(SEASON), week: String(week), results: "1" });
          const response = await fetch(`/api/nfl/schedule?${params}`, { signal: controller.signal, headers: { Accept: "application/json" } });
          const body = response.ok ? await response.json() : null;
          if (active && body) setScores({ week, map: liveScoreMap(extractScheduleGames(body)) });
        } catch {
          // Keep the last scores; the next poll tries again.
        }
      }
      if (active) timer = setTimeout(load, LIVE_POLL_MS);
    }
    const onVisible = () => { if (document.visibilityState === "visible") load(); };
    load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [wanted, week]);

  return wanted && scores.week === week ? scores.map : EMPTY_LIVE;
}
const EMPTY_LIVE = new Map();

function hasFinalResult(row) {
  const away = Number(row?.actualAwayScore);
  const home = Number(row?.actualHomeScore);
  return Boolean(
    row?.actualWinner &&
      Number.isFinite(away) &&
      Number.isFinite(home) &&
      !(away === 0 && home === 0)
  );
}

function matchupKey(week, away, home) {
  return `${Number(week) || 0}:${normalizeTeamCode(away)}:${normalizeTeamCode(home)}`;
}

function scheduleCacheKey(season, week) {
  return `${SCHEDULE_CACHE_PREFIX}:${season}:${week}`;
}

function readScheduleCache(season, week) {
  try {
    const raw = sessionStorage.getItem(scheduleCacheKey(season, week));
    if (!raw) return null;
    const cached = JSON.parse(raw);
    const age = Date.now() - Number(cached.savedAt || 0);

    if (!Array.isArray(cached.games) || age > SCHEDULE_CACHE_TTL_MS) {
      sessionStorage.removeItem(scheduleCacheKey(season, week));
      return null;
    }

    return { games: cached.games };
  } catch {
    return null;
  }
}

function writeScheduleCache(season, week, payload) {
  try {
    const games = extractScheduleGames(payload);
    if (!games.length) return;
    sessionStorage.setItem(
      scheduleCacheKey(season, week),
      JSON.stringify({ games, savedAt: Date.now() })
    );
  } catch {
    // Optional cache only.
  }
}

function fetchSchedule(season, week, signal) {
  const requestKey = `${season}:${week}`;
  if (pendingScheduleRequests.has(requestKey)) {
    return pendingScheduleRequests.get(requestKey);
  }

  const params = new URLSearchParams({
    season: String(season),
    week: String(week),
    refresh: String(Math.floor(Date.now() / 60000)),
  });

  const request = fetch(`/api/nfl/schedule?${params.toString()}`, {
    signal,
    cache: "no-store",
    headers: { Accept: "application/json" },
  })
    .then(async (response) => {
      const text = await response.text();
      let body;

      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        throw new Error(
          response.ok
            ? "The schedule endpoint returned invalid JSON"
            : text.slice(0, 200) ||
                `Schedule request failed (${response.status})`
        );
      }

      if (!response.ok) {
        throw new Error(extractErrorMessage(body, response.status));
      }

      return body;
    })
    .finally(() => pendingScheduleRequests.delete(requestKey));

  pendingScheduleRequests.set(requestKey, request);
  return request;
}

function extractErrorMessage(body, status) {
  const value =
    body?.error?.message ||
    body?.details ||
    body?.message ||
    body?.error;

  if (typeof value === "string" && value.trim()) return value;
  return `Schedule request failed (${status})`;
}

function extractScheduleGames(body) {
  return (
    [body?.games, body?.data, body?.response, body?.schedule?.games].find(
      Array.isArray
    ) || []
  );
}

function mergeSchedulePayloads(livePayload, cachedPayload) {
  const merged = new Map();
  const games = [
    ...extractScheduleGames(cachedPayload),
    ...extractScheduleGames(livePayload),
  ];

  for (const rawGame of games) {
    const mapped = mapScheduleGame(rawGame);
    if (!mapped.away || !mapped.home || !mapped.week) continue;
    const key = matchupKey(mapped.week, mapped.away, mapped.home);
    merged.set(key, rawGame);
  }

  return { games: [...merged.values()] };
}

function mapScheduleGame(apiGame) {
  const away = normalizeTeamCode(
    apiGame?.visitor_team?.abbreviation ||
      apiGame?.away_team?.abbreviation ||
      apiGame?.away?.abbreviation ||
      apiGame?.away_team_abbreviation ||
      apiGame?.away
  );

  const home = normalizeTeamCode(
    apiGame?.home_team?.abbreviation ||
      apiGame?.home?.abbreviation ||
      apiGame?.home_team_abbreviation ||
      apiGame?.home
  );

  const sourceDate =
    apiGame?.date ||
    apiGame?.datetime ||
    apiGame?.start_time ||
    apiGame?.commence_time ||
    null;

  return {
    id: String(apiGame?.id || `${away}-${home}-${sourceDate}`),
    week: Number(apiGame?.week || 0),
    season: Number(apiGame?.season || SEASON),
    away,
    home,
    awayName:
      TEAM_NAMES[away] || apiGame?.visitor_team?.full_name || away,
    homeName: TEAM_NAMES[home] || apiGame?.home_team?.full_name || home,
    sourceDate,
    date: sourceDate,
    time: sourceDate,
    venue:
      typeof apiGame?.venue === "string"
        ? apiGame.venue
        : apiGame?.venue?.fullName ||
          apiGame?.venue?.name ||
          "Venue unavailable",
    status: apiGame?.status || apiGame?.status_state || "Scheduled",
    resultGame: apiGame,
    scheduleContext: apiGame?.scheduleContext || null,
    weather: apiGame?.weather || null,
  };
}

function getMarketExpectedScores(event) {
  return getCoreMarket(event);
}

function normalizeName(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function normalizeTeamCode(code) {
  const value = String(code || "").trim().toUpperCase();
  return (
    {
      WAS: "WSH",
      LA: "LAR",
      JAC: "JAX",
      OAK: "LV",
      SD: "LAC",
      STL: "LAR",
    }[value] || value
  );
}

function finiteNumberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function projectedMargin(row) {
  const away = Number(row.fourthDownAwayScore);
  const home = Number(row.fourthDownHomeScore);
  return Number.isFinite(away) && Number.isFinite(home)
    ? Math.abs(away - home)
    : 99;
}

function displayScore(value) {
  return Number.isFinite(Number(value)) ? Number(value) : "-";
}

function teamName(code) {
  return TEAM_NAMES[normalizeTeamCode(code)] || code || "Not available";
}

// Under the heading while any upcoming pick can still change (owner, 2026-12-09): picks aren't final,
// but on current data this is how we'd swing. One dot per final injury report this week, filled once
// every pick waiting on it has locked in.
function tentativePicks(predictions, now) {
  return predictions.filter((row) => !hasFinalResult(row) && normalizeTeamCode(row.fourthDownPick) &&
    Date.parse(row.kickoff) > now && !pickIsFinal(row));
}

function lockReports(predictions, now) {
  const reports = new Map();
  for (const row of predictions) {
    if (hasFinalResult(row) || !normalizeTeamCode(row.fourthDownPick) || !(Date.parse(row.kickoff) > now)) continue;
    const at = finalReportAt(row.kickoff);
    if (!at) continue;
    const report = reports.get(at) || { at, locked: true };
    report.locked = report.locked && pickIsFinal(row);
    reports.set(at, report);
  }
  return [...reports.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

function LockTimeline({ predictions }) {
  const [now] = useState(() => Date.now());
  if (!tentativePicks(predictions, now).length) return null;
  const reports = lockReports(predictions, now);
  return (
    <div className="lock-timeline" role="note">
      <span className="lock-timeline-label">Picks lock as injury reports land</span>
      <ol className="lock-timeline-steps">
        {reports.map((report) => {
          const when = formatKickoff(new Date(report.at));
          return (
            <li key={report.at} className={report.locked ? "locked" : ""}
              title={report.locked ? `Locked in after the ${when} report` : `Locks after the ${when} report`}>
              <span className="lock-timeline-dot" aria-hidden="true" />
              <span className="visually-hidden">{report.locked ? "Locked in after the " : "Locks after the "}</span>
              {new Date(report.at).toLocaleDateString(undefined, { weekday: "short" })}
              <span className="visually-hidden"> report ({when})</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// Picks are a lean until their game's final injury report, then locked in (pickStatus.js).
function PickStatusTag({ prediction }) {
  const [now] = useState(() => Date.now());
  const started = Date.parse(prediction?.kickoff) <= now;
  const locked = started || pickIsFinal(prediction);
  const label = started ? "Locked in: the game has started" : locked ? "Locked in after the final injury report" : "How we're leaning: locks after the final injury report";
  return (
    <span className={`pick-lock${locked ? " locked" : ""}`} title={label}>
      {locked ? <Lock size={18} aria-hidden="true" /> : <LockOpen size={18} aria-hidden="true" />}
      <span className="visually-hidden">{label}</span>
    </span>
  );
}

function TeamNewsNote({ prediction }) {
  if (hasFinalResult(prediction)) return null;
  const made = new Date(prediction.generatedAt);
  const when = Number.isNaN(made.getTime()) ? null : formatKickoff(made);
  const report = finalReportAt(prediction.kickoff);
  const reportWhen = report ? formatKickoff(new Date(report)) : null;
  return (
    <p className="team-news-note">
      {pickIsFinal(prediction)
        ? "Locked in after the NFL's final injury report for this game. This pick won't change."
        : `Our current lean${when ? `, based on team news up to ${when}` : ""}. If injury news changes the picture, so will this pick. It locks in after the NFL's final injury report${reportWhen ? ` (${reportWhen})` : ""}.`}
    </p>
  );
}

function formatKickoff(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Kickoff TBC";
  return date.toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

function sortPredictions(first, second) {
  const completedOrder = Number(hasFinalResult(first)) - Number(hasFinalResult(second));
  if (completedOrder) return completedOrder;
  const firstDate = new Date(first.kickoff || 0).getTime();
  const secondDate = new Date(second.kickoff || 0).getTime();
  return (Number.isFinite(firstDate) ? firstDate : 0) - (Number.isFinite(secondDate) ? secondDate : 0) ||
    String(first.id || resultGameKey(first)).localeCompare(String(second.id || resultGameKey(second)));
}
