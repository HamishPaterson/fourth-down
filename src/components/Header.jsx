import TeamLogo from "./TeamLogo.jsx";
import { TEAM_NAMES } from "../data.js";
import { helmetFor } from "../services/teamHelmets.js";

// On the left, the favourite team's helmet as the logo; on the right, the user's favourite team, which opens its team page.
export default function Header({ onHome, favoriteTeam, onOpenFavorite, canGoBack = false }) {
  return (
    <header className={`header premium-header app-header${canGoBack ? " has-back" : ""}`}>
      <button type="button" className="brand" onClick={onHome} aria-label="Fourth Down, this week's picks">
        <img className="brand-logo" src={helmetFor(favoriteTeam)} alt="" width="64" height="54" />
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
