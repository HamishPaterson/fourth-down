import TeamLogo from "./TeamLogo.jsx";
import { TEAM_NAMES } from "../data.js";

// Brand mark on the left; on the right, the user's favourite team, which opens its team page.
export default function Header({ onHome, favoriteTeam, onOpenFavorite, canGoBack = false }) {
  return (
    <header className={`header premium-header app-header${canGoBack ? " has-back" : ""}`}>
      <button type="button" className="brand" onClick={onHome} aria-label="Fourth Down, this week's picks">
        <img className="brand-logo" src="/logo.svg" alt="" width="58" height="44" />
        <strong>Fourth Down</strong>
      </button>

      {favoriteTeam && (
        <button type="button" className="header-round-button header-team-button" onClick={onOpenFavorite}
          aria-label={`Open ${TEAM_NAMES[favoriteTeam] || favoriteTeam}`}>
          <TeamLogo team={favoriteTeam} size={30} />
        </button>
      )}
    </header>
  );
}
