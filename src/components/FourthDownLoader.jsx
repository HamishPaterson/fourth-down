import { readFavoriteTeam } from "../services/favoriteTeamPreference.js";
import { helmetFor } from "../services/teamHelmets.js";

export default function FourthDownLoader() {
  const helmet = helmetFor(readFavoriteTeam());
  return (
    <div className="fourth-down-loader" role="status" aria-live="polite" aria-busy="true">
      <div className="fourth-down-loader-brand" aria-hidden="true">
        <img className="fourth-down-loader-mark" src={helmet} alt="" width="64" height="54" />
        <span>
          <strong>Fourth Down</strong>
          <small>NFL INTELLIGENCE</small>
        </span>
      </div>
      <img
        className="fourth-down-loader-animation"
        src="/loaders/football_spinning.webp"
        alt=""
        aria-hidden="true"
      />
      <div className="fourth-down-loader-reduced" aria-hidden="true">
        <img className="fourth-down-loader-mark" src={helmet} alt="" width="64" height="54" />
      </div>
      <span className="fourth-down-loader-label">Loading...</span>
    </div>
  );
}
