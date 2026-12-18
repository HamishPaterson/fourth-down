import React from "react";
import { jerseyFor, uniformFor, UNIFORM_MIN_SIZE } from "../services/teamHelmets.js";
import { isTeamCode } from "../services/favoriteTeamPreference.js";

// A team's mark in the app: its home jersey, or its full uniform from UNIFORM_MIN_SIZE up
// (scripts/makeJerseys.mjs). The official NFL
// team logos were removed on 18 Dec 2026; don't bring league or team logos back.
export default function TeamLogo({
  team,
  size = 70,
  className = "",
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
    src: size >= UNIFORM_MIN_SIZE ? uniformFor(code) : jerseyFor(code),
    alt: `${code} ${size >= UNIFORM_MIN_SIZE ? "uniform" : "jersey"}`,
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
