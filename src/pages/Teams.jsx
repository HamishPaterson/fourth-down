import { useEffect, useMemo, useState } from "react";
import { ArrowRight, ChevronRight, Layers, Search, X } from "lucide-react";
import { getTeams } from "../services/nflApi.js";
import { getTeamTheme } from "../services/teamThemes.js";
import TeamLogo from "../components/TeamLogo.jsx";
import TeamCardStats from "../components/TeamCardStats.jsx";
import FourthDownLoader from "../components/FourthDownLoader.jsx";
import { shouldShowBlockingLoader } from "../components/fourthDownLoader.js";
import { loadSearchIndex, searchEverything } from "../services/searchIndex.js";

const CODE_ALIASES = { WAS: "WSH", LA: "LAR", OAK: "LV", SD: "LAC", STL: "LAR", JAC: "JAX" };
const teamCode = (value) => { const code = String(value || "").toUpperCase(); return CODE_ALIASES[code] || code; };

export default function Teams({ onOpenTeam, onOpenConference }) {
  const [teams, setTeams] = useState([]);
  const [status, setStatus] = useState("Loading NFL teams...");
  const [query, setQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(null);
  const [searchError, setSearchError] = useState("");
  const results = useMemo(() => searchEverything(searchIndex, query), [searchIndex, query]);
  const searching = query.trim().length >= 2;
  const teamFor = (code) => teams.find((team) => teamCode(team.abbreviation) === teamCode(code));
  const openCode = (code) => { const team = teamFor(code); if (team) onOpenTeam(team); };

  // The search list loads the first time someone starts typing, then stays for the visit.
  function prepareSearch() {
    if (searchIndex) return;
    loadSearchIndex().then((index) => { setSearchIndex(index); setSearchError(""); })
      .catch(() => setSearchError("Search isn't available right now. Try again in a moment."));
  }

  useEffect(() => {
    const controller = new AbortController();
    getTeams(controller.signal)
      .then((data) => {
        setTeams(data);
        setStatus(`${data.length} teams loaded`);
      })
      .catch((error) => {
        if (error.name !== "AbortError") setStatus(error.message);
      });
    return () => controller.abort();
  }, []);

  if (shouldShowBlockingLoader({
    loading: status.startsWith("Loading"),
    hasContent: teams.length > 0,
  })) {
    return <FourthDownLoader />;
  }

  return (
    <section className="teams-page">
      <div className="section-heading">
        <div>
          <span className="eyebrow">LIVE BACKEND DATA</span>
          <h1>NFL Teams</h1>
        </div>
        <span className="count-pill">{status}</span>
      </div>

      <button
        type="button"
        onClick={onOpenConference}
        aria-label="Open conference and division view"
        style={{
          width: "100%",
          boxSizing: "border-box",
          border: 0,
          borderRadius: "24px",
          background: "var(--fd-surface)",
          color: "#ffffff",
          padding: "18px",
          margin: "0 0 22px",
          display: "grid",
          gridTemplateColumns: "48px minmax(0, 1fr) 24px",
          alignItems: "center",
          columnGap: "14px",
          textAlign: "left",
          cursor: "pointer",
          overflow: "hidden",
          appearance: "none",
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: "48px",
            height: "48px",
            borderRadius: "14px",
            display: "grid",
            placeItems: "center",
            color: "var(--accent)",
            background: "color-mix(in srgb, var(--accent) 11%, transparent)",
            border: "1px solid color-mix(in srgb, var(--accent) 30%, transparent)",
          }}
        >
          <Layers size={23} />
        </span>

        <span style={{ minWidth: 0, display: "grid", rowGap: "4px" }}>
          <span
            style={{
              color: "var(--accent)",
              fontSize: "0.7rem",
              fontWeight: 800,
              lineHeight: 1.2,
              letterSpacing: "0.12em",
            }}
          >
            LEAGUE STRUCTURE
          </span>
          <span
            style={{
              color: "#ffffff",
              fontSize: "clamp(1rem, 2.5vw, 1.25rem)",
              fontWeight: 800,
              lineHeight: 1.25,
              overflowWrap: "anywhere",
            }}
          >
            Conference and division view
          </span>
          <span
            style={{
              color: "rgba(255,255,255,0.7)",
              fontSize: "0.88rem",
              lineHeight: 1.4,
              overflowWrap: "anywhere",
            }}
          >
            Browse the AFC and NFC by division.
          </span>
        </span>

        <ChevronRight aria-hidden="true" size={21} color="var(--accent)" />
      </button>

      <div className="teams-search" role="search">
        <label className="teams-search-box">
          <Search size={18} aria-hidden="true" />
          <span className="visually-hidden">Search teams, coaches, players and stadiums</span>
          <input type="search" value={query} placeholder="Search teams, coaches, players, stadiums"
            autoComplete="off" enterKeyHint="search"
            onFocus={prepareSearch}
            onChange={(event) => { prepareSearch(); setQuery(event.target.value); }} />
          {query && (
            <button type="button" className="teams-search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </label>
      </div>

      {searching ? (
        <SearchResults results={results} loading={!searchIndex && !searchError} error={searchError}
          playersUnavailable={searchIndex?.playersUnavailable} query={query.trim()} onOpenCode={openCode} />
      ) : (
      <div className="team-grid">
        {teams.map((team) => {
          return (
            <button
              type="button"
              className="card api-team team-colour-card"
              key={team.id}
              style={getTeamTheme(team.abbreviation)}
              onClick={() => onOpenTeam(team)}
            >
              <span className="team-card-logo-stage">
                <TeamLogo team={team.abbreviation} size={74} />
              </span>
              <span className="team-card-copy">
                <strong>{team.full_name}</strong>
              </span>
              <TeamCardStats division={[team.conference, team.division].filter(Boolean).join(" ")} team={team.abbreviation} />
              <ArrowRight className="team-card-arrow" size={18} />
            </button>
          );
        })}
      </div>
      )}
    </section>
  );
}

function SearchResults({ results, loading, error, playersUnavailable, query, onOpenCode }) {
  if (error) return <p className="teams-search-note" role="status">{error}</p>;
  if (loading) return <p className="teams-search-note" role="status">Searching…</p>;
  const { teams, coaches, stadiums, players, morePlayers } = results;
  const total = teams.length + coaches.length + stadiums.length + players.length;
  if (!total) return <p className="teams-search-note" role="status">Nothing found for “{query}”.</p>;
  const row = (key, code, title, detail) => (
    <li key={key}>
      <button type="button" className="teams-search-result" onClick={() => onOpenCode(code)}>
        <TeamLogo team={code} size={34} />
        <span><strong>{title}</strong><small>{detail}</small></span>
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    </li>
  );
  return (
    <div className="teams-search-results" aria-live="polite">
      {teams.length > 0 && <section><h2>Teams</h2><ul>{teams.map((team) => row(`t:${team.code}`, team.code, team.name, team.code))}</ul></section>}
      {coaches.length > 0 && <section><h2>Head coaches</h2><ul>{coaches.map((team) => row(`c:${team.code}`, team.code, team.coach, team.name))}</ul></section>}
      {stadiums.length > 0 && <section><h2>Stadiums</h2><ul>{stadiums.flatMap((stadium) => stadium.teams.map((code) => row(`s:${stadium.name}:${code}`, code, stadium.name, `Home of ${code}`)))}</ul></section>}
      {players.length > 0 && (
        <section>
          <h2>Players</h2>
          <ul>{players.map((player) => row(`p:${player.id}`, player.team,
            player.name, [player.position, player.number != null ? `#${player.number}` : null, player.team].filter(Boolean).join(" · ")))}</ul>
          {morePlayers > 0 && <p className="teams-search-note">{morePlayers} more player{morePlayers === 1 ? "" : "s"}. Type more of the name to narrow it down.</p>}
        </section>
      )}
      {playersUnavailable && <p className="teams-search-note">Player search is unavailable right now.</p>}
    </div>
  );
}
