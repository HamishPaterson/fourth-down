import React from "react";
import { badgeFor, uniformFor } from "../services/teamHelmets.js";
import { isTeamCode } from "../services/favoriteTeamPreference.js";

// A team's mark in the app: the owner's round letter badge. Pass `uniform` for the full player figure, only where
// the spot is tall enough to show all of it (the team page); in square or short spots it shrinks or gets cut off. The official NFL
// team logos were removed on 18 Dec 2026; don't bring league or team logos back.
export default function TeamLogo({
  team,
  size = 70,
  className = "",
  uniform = false,
}) {
  const code = String(team || "").toUpperCase();

  if (!isTeamCode(code)) {
    return (
      <div
        className={className}
        style={{
          width: size,
          height: size,
          display: "grid",
          placeItems: "center",
          flexShrink: 0,
          borderRadius: 12,
          background: "#263246",
          color: "#ffffff",
          fontWeight: 800,
        }}
      >
        {code || "NFL"}
      </div>
    );
  }

  return React.createElement("img", {
    src: uniform ? uniformFor(code) : badgeFor(code),
    alt: `${code} ${uniform ? "uniform" : "badge"}`,
    width: size,
    height: size,
    className,
    style: {
      width: size,
      height: size,
      display: "block",
      flexShrink: 0,
      objectFit: "contain",
      objectPosition: "center",
    },
    onError: (event) => {
      event.currentTarget.style.visibility = "hidden";
    },
  });
}
