import { useEffect, useState } from "react";
import { apiFetch as fetch } from "../services/supabaseAuth.js";
import { lineMovementRows } from "../services/lineMovementRows.js";
import { teamNickname } from "../services/teamAccent.js";

// Opening, current and closing prices for one game. Shows nothing until price history is
// switched on and something has been saved for this game.
export default function LineMovement({ away, home, season }) {
  const [history, setHistory] = useState(null);

  useEffect(() => {
    if (!away || !home) return undefined;
    const controller = new AbortController();
    const params = new URLSearchParams({ priceHistory: "1", away, home, season: String(season) });
    fetch(`/api/nfl/odds?${params}`, { signal: controller.signal, headers: { Accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then(setHistory)
      .catch((error) => { if (error?.name !== "AbortError") setHistory(null); });
    return () => controller.abort();
  }, [away, home, season]);

  if (!history?.available) return null;
  const rows = lineMovementRows(history.markets, (side) => teamNickname(side === "home" ? home : away));
  if (!rows.length) return null;
  const hasClose = rows.some((row) => row.isClosing);

  return (
    <section className="card line-movement">
      <span className="eyebrow">LINE MOVEMENT</span>
      <div className="team-statistics-table prediction-table">
        <div className="team-statistics-row team-statistics-header line-movement-row">
          <strong>Bet</strong><span>Opened</span><span>{hasClose ? "Closed" : "Now"}</span><strong>Move</strong>
        </div>
        {rows.map((row) => (
          <div className="team-statistics-row matchup-stat-row line-movement-row" key={row.key}>
            <strong>{row.side} <small>{row.market}</small></strong>
            <span>{row.opening || "—"}</span>
            <span>{row.now || "—"}</span>
            <strong className={`line-movement-${row.moved.toLowerCase()}`}>{row.moved}</strong>
          </div>
        ))}
      </div>
      <p className="matchup-breakdown-key">
        Middle price across US bookmakers. “Backed” means the price shortened or the line moved against that side, so
        money came for it; “Drifted” means the opposite.{hasClose ? " The closing price is the last read before kickoff." : ""}
      </p>
    </section>
  );
}
