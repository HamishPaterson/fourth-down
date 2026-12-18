import { jerseyFor } from "./teamHelmets.js";
export const TEAM_THEMES = {
  ARI: ["#97233F", "#FFB612"],
  ATL: ["#A71930", "#A5ACAF"],
  BAL: ["#241773", "#9E7C0C"],
  BUF: ["#00338D", "#C60C30"],
  CAR: ["#0085CA", "#BFC0BF"],
  CHI: ["#0B162A", "#C83803"],
  CIN: ["#FB4F14", "#FFFFFF"],
  CLE: ["#311D00", "#FF3C00"],
  DAL: ["#003594", "#869397"],
  DEN: ["#FB4F14", "#002244"],
  DET: ["#0076B6", "#B0B7BC"],
  GB: ["#203731", "#FFB612"],
  HOU: ["#03202F", "#A71930"],
  IND: ["#002C5F", "#A2AAAD"],
  JAX: ["#006778", "#D7A22A"],
  KC: ["#E31837", "#FFB81C"],
  LV: ["#000000", "#A5ACAF"],
  LAC: ["#0080C6", "#FFC20E"],
  LAR: ["#003594", "#FFA300"],
  MIA: ["#008E97", "#FC4C02"],
  MIN: ["#4F2683", "#FFC62F"],
  NE: ["#002244", "#C60C30"],
  NO: ["#D3BC8D", "#FFFFFF"],
  NYG: ["#0B2265", "#A71930"],
  NYJ: ["#125740", "#FFFFFF"],
  PHI: ["#004C54", "#A5ACAF"],
  PIT: ["#101820", "#FFB612"],
  SF: ["#AA0000", "#B3995D"],
  SEA: ["#002244", "#69BE28"],
  TB: ["#D50A0A", "#FF7900"],
  TEN: ["#0C2340", "#4B92DB"],
  WSH: ["#5A1414", "#FFB612"],
};

export function normalizeTeamCode(code) {
  const normalized = String(code || "").trim().toUpperCase();
  const aliases = { WAS: "WSH", LA: "LAR" };
  return aliases[normalized] || normalized;
}

export function getTeamTheme(code) {
  const normalized = normalizeTeamCode(code);
  const [primary, secondary] = TEAM_THEMES[normalized] || ["#FFFFFF", "#A3A3A3"];

  return {
    "--team-primary": primary,
    "--team-secondary": secondary,
    "--team-glow": teamGlow(primary, secondary),
    "--team-watermark": TEAM_THEMES[normalized] ? `url("${jerseyFor(normalized)}")` : "none",
  };
}

// The colour a card fades in from. Usually the team's main colour, but a near-black main
// colour (Steelers, Raiders, Bears) would vanish on the dark cards, so those use their
// second colour instead.
export function teamGlow(primary, secondary) {
  return relativeLuminance(primary) < 0.011 ? secondary : primary;
}

function relativeLuminance(hex) {
  const value = String(hex || "").replace("#", "");
  if (!/^[0-9a-f]{6}$/i.test(value)) return 1;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const channel = parseInt(value.slice(i, i + 2), 16) / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}