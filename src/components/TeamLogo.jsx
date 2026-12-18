import React from "react";
import { badgeFor } from "../services/teamHelmets.js";
import { isTeamCode } from "../services/favoriteTeamPreference.js";

// A team's mark in the app: the owner's round letter badge. The official NFL team logos were removed on
// 18 Dec 2026, and the owner rejected player uniforms ("yuck"); don't bring either back.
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
    src: badgeFor(code),
    alt: `${code} badge`,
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
