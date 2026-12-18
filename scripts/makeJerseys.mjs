// Draws each NFL team's home jersey from the front: colours and numbers only, no team, league or maker logos and no
// wordmarks. Each wears the number of the team's best-rated active player (data/player-ratings-2026.js), saved in
// data/jersey-numbers-2026.js. Used for small team marks across the app (src/components/TeamLogo.jsx); large spots
// show the full uniform, public/uniforms/<team>.png, cut from the owner's uniform pictures with the same numbers put
// on the chest by hand (they don't come from this script). The header keeps the helmet.
// Run after a change: node scripts/makeJerseys.mjs [roster_weekly_2026.csv]
//   writes public/jerseys/<team>.svg and data/jersey-numbers-2026.js. Without a roster file it downloads NFLverse's
//   weekly rosters for the jersey numbers.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseGenericCsv } from "./update-nflverse.mjs";
import RATINGS from "../data/player-ratings-2026.js";
const BODY = "M78 16Q100 42 122 16L152 24 188 60 164 88 148 74 148 186Q100 192 52 186L52 74 36 88 12 60 48 24Z";
const SLEEVES = "M146 14L204 60 166 104 146 76ZM54 14L-4 60 34 104 54 76Z";
// A band across both sleeves, `from` and `to` points in from the cuff.
function band(from, to) {
  const cuff = [[188, 60], [164, 88]], k = Math.SQRT1_2;
  const at = (t, flip) => cuff.map(([x, y]) => [x - t * k, y - t * k]).concat([]).map(([x, y]) => flip ? [200 - x, y] : [x, y]);
  const side = (flip) => { const a = at(from, flip), b = at(to, flip); return `M${[a[0], a[1], b[1], b[0]].map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L")}Z`; };
  return side(false) + side(true);
}
const shade = (h, k) => "#" + [1, 3, 5].map((i) => { const v = parseInt(h.slice(i, i + 2), 16); return Math.round(k < 0 ? v * (1 + k) : v + (255 - v) * k).toString(16).padStart(2, "0"); }).join("");
const digits = (text, x, y, size, number, outline, width) => `<text x="${x}" y="${y}" text-anchor="middle" font-family="'Arial Black','Arial',sans-serif" font-weight="900" font-size="${String(text).length > 1 ? size : size * 1.1}" letter-spacing="-2" fill="${number}"${outline ? ` stroke="${outline}" stroke-width="${width}" paint-order="stroke" stroke-linejoin="round"` : ""}>${text}</text>`;
function jersey({ body, sleeve = body, number, outline, stripes = [], collar = outline || number, tiger = false }, shirt) {
  const bands = stripes.map(([colour, from, to]) => `<path d="${band(from, to)}" fill="${colour}"/>`).join("");
  const tigers = tiger ? [6, 15, 24].map((t) => `<path d="${band(t, t + 5)}" fill="#17181C"/>`).join("") : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="4 8 192 188"><defs><clipPath id="j"><path d="${BODY}"/></clipPath>
<linearGradient id="l" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FFF" stop-opacity=".22"/><stop offset=".55" stop-color="#FFF" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".28"/></linearGradient></defs>
<g clip-path="url(#j)"><path d="${BODY}" fill="${body}"/><path d="${SLEEVES}" fill="${sleeve}"/>${bands}${tigers}
<path d="M52 74L52 186M148 74L148 186" stroke="${shade(body, -.35)}" stroke-width="3" opacity=".5"/>
${digits(shirt, 100, 118, 64, number, outline, 5)}
<path d="${BODY}" fill="url(#l)"/></g>
<path d="M78 16Q100 42 122 16" fill="none" stroke="${collar}" stroke-width="7" stroke-linecap="round"/>
<path d="${BODY}" fill="none" stroke="#000" stroke-opacity=".45" stroke-width="3" stroke-linejoin="round"/></svg>\n`;
}
const W = "#FFFFFF", BK = "#17181C";
const s = (...colours) => colours.map((c, i) => [c, 6 + i * 6, 11 + i * 6]);
// body, sleeve (if different), number, number outline, sleeve stripes, collar; pants, pant stripes, socks, sock stripes
const TEAMS = {
  ARI: { body: "#97233F", number: W, outline: BK, collar: W, pants: W, pantStripes: ["#97233F"], socks: "#97233F", sockStripes: [W] },
  ATL: { body: BK, number: W, outline: "#A71930", stripes: s("#A71930"), pants: W, pantStripes: [BK, "#A71930"], socks: BK, sockStripes: ["#A71930"] },
  BAL: { body: "#241773", number: W, outline: BK, collar: "#9E7C0C", pants: W, pantStripes: ["#241773", BK], socks: BK, sockStripes: ["#241773"] },
  BUF: { body: "#00338D", number: W, outline: "#C60C30", stripes: s(W, "#C60C30", W), pants: W, pantStripes: ["#00338D", "#C60C30"], socks: "#00338D", sockStripes: [W, "#C60C30"] },
  CAR: { body: BK, number: W, outline: "#0085CA", stripes: s("#0085CA"), pants: "#A5ACAF", pantStripes: ["#0085CA"], socks: BK, sockStripes: ["#0085CA"] },
  CHI: { body: "#0B162A", number: W, outline: "#C83803", stripes: s("#C83803", W, "#C83803"), pants: W, pantStripes: ["#0B162A", "#C83803"], socks: "#0B162A", sockStripes: ["#C83803", W] },
  CIN: { body: BK, sleeve: "#FB4F14", number: W, outline: "#FB4F14", tiger: true, pants: W, pantStripes: [BK, "#FB4F14"], socks: BK, sockStripes: ["#FB4F14"] },
  CLE: { body: "#311D00", number: W, outline: "#FF3C00", stripes: s("#FF3C00", W, "#FF3C00"), pants: W, pantStripes: ["#FF3C00", "#311D00"], socks: "#FF3C00", sockStripes: ["#311D00", W] },
  DAL: { body: W, number: "#003594", outline: "#869397", collar: "#003594", stripes: s("#003594"), pants: "#A7B6C2", pantStripes: ["#003594", W], socks: "#003594", sockStripes: [W] },
  DEN: { body: "#FB4F14", number: W, outline: "#002244", collar: "#002244", pants: W, pantStripes: ["#002244", "#FB4F14"], socks: "#FB4F14", sockStripes: ["#002244"] },
  DET: { body: "#0076B6", number: W, outline: "#B0B7BC", stripes: s(W), pants: "#B0B7BC", pantStripes: ["#0076B6"], socks: "#0076B6", sockStripes: [W] },
  GB: { body: "#203731", number: W, outline: "#FFB612", stripes: s("#FFB612", W, "#FFB612"), pants: "#FFB612", pantStripes: ["#203731", W], socks: "#203731", sockStripes: ["#FFB612", W] },
  HOU: { body: "#03202F", number: W, outline: "#A71930", stripes: s("#A71930"), pants: W, pantStripes: ["#03202F", "#A71930"], socks: "#03202F", sockStripes: ["#A71930"] },
  IND: { body: "#002C5F", number: W, outline: null, collar: W, stripes: s(W), pants: W, pantStripes: ["#002C5F"], socks: "#002C5F", sockStripes: [W] },
  JAX: { body: "#006778", number: W, outline: "#D7A22A", collar: BK, pants: W, pantStripes: ["#006778", "#D7A22A"], socks: BK, sockStripes: ["#006778"] },
  KC: { body: "#E31837", number: W, outline: "#FFB81C", stripes: s(W, "#FFB81C"), pants: W, pantStripes: ["#E31837", "#FFB81C"], socks: "#E31837", sockStripes: [W, "#FFB81C"] },
  LV: { body: BK, number: W, outline: "#A5ACAF", collar: "#A5ACAF", pants: "#A5ACAF", pantStripes: [BK], socks: BK, sockStripes: ["#A5ACAF"] },
  LAC: { body: "#0080C6", number: W, outline: "#FFC20E", stripes: s("#FFC20E"), pants: W, pantStripes: ["#FFC20E", "#0080C6"], socks: "#0080C6", sockStripes: ["#FFC20E"] },
  LAR: { body: "#003594", number: "#FFD100", outline: null, collar: "#FFD100", stripes: s("#FFD100"), pants: "#FFD100", pantStripes: ["#003594"], socks: "#003594", sockStripes: ["#FFD100"] },
  MIA: { body: "#008E97", number: W, outline: "#FC4C02", stripes: s("#FC4C02"), pants: W, pantStripes: ["#008E97", "#FC4C02"], socks: "#008E97", sockStripes: ["#FC4C02"] },
  MIN: { body: "#4F2683", number: W, outline: "#FFC62F", stripes: s(W, "#FFC62F"), pants: W, pantStripes: ["#4F2683", "#FFC62F"], socks: "#4F2683", sockStripes: ["#FFC62F", W] },
  NE: { body: "#002244", number: W, outline: "#C60C30", stripes: s("#C60C30", W), pants: "#B0B7BC", pantStripes: ["#002244", "#C60C30"], socks: "#002244", sockStripes: ["#C60C30"] },
  NO: { body: BK, number: "#D3BC8D", outline: null, collar: "#D3BC8D", stripes: s("#D3BC8D"), pants: "#D3BC8D", pantStripes: [BK], socks: BK, sockStripes: ["#D3BC8D"] },
  NYG: { body: "#0B2265", number: W, outline: "#A71930", stripes: s("#A71930", W), pants: "#A5ACAF", pantStripes: ["#0B2265", "#A71930"], socks: "#A71930", sockStripes: [W] },
  NYJ: { body: "#125740", number: W, outline: null, collar: W, stripes: s(W), pants: W, pantStripes: ["#125740"], socks: "#125740", sockStripes: [W] },
  PHI: { body: "#004C54", number: W, outline: BK, stripes: s("#A5ACAF"), pants: W, pantStripes: ["#004C54", BK], socks: "#004C54", sockStripes: [W] },
  PIT: { body: "#101820", number: "#FFB612", outline: null, stripes: s("#FFB612"), pants: "#FFB612", pantStripes: [BK], socks: BK, sockStripes: ["#FFB612", "#FFB612"] },
  SF: { body: "#AA0000", number: W, outline: BK, stripes: s(W, "#B3995D", W), pants: "#B3995D", pantStripes: ["#AA0000", W], socks: "#AA0000", sockStripes: [W, "#B3995D"] },
  SEA: { body: "#002244", number: W, outline: "#69BE28", stripes: s("#69BE28"), pants: "#002244", pantStripes: ["#69BE28"], socks: "#002244", sockStripes: ["#69BE28"] },
  TB: { body: "#D50A0A", number: W, outline: "#34302B", collar: "#34302B", pants: "#5E5650", pantStripes: ["#D50A0A", W], socks: "#D50A0A", sockStripes: ["#34302B"] },
  TEN: { body: "#4B92DB", number: W, outline: "#0C2340", stripes: s("#0C2340"), pants: W, pantStripes: ["#0C2340", "#4B92DB"], socks: "#0C2340", sockStripes: ["#4B92DB"] },
  WSH: { body: "#5A1414", number: W, outline: "#FFB612", stripes: s("#FFB612", W), pants: W, pantStripes: ["#5A1414", "#FFB612"], socks: "#5A1414", sockStripes: ["#FFB612", W] },
};


// The number of each team's best-rated active player, from the ratings and that week's roster.
async function jerseyNumbers(rosterFile) {
  const text = rosterFile ? readFileSync(rosterFile, "utf8") : await (await fetch(
    `https://github.com/nflverse/nflverse-data/releases/download/weekly_rosters/roster_weekly_${RATINGS.season}.csv`)).text();
  const rows = parseGenericCsv(text).filter((row) => Number(row.season) === RATINGS.season);
  const week = Math.max(...rows.map((row) => Number(row.week)).filter(Number.isFinite));
  const current = new Map(rows.filter((row) => Number(row.week) === week).map((row) => [row.gsis_id, row]));
  const alias = { LA: "LAR", WAS: "WSH", OAK: "LV", SD: "LAC" };
  const numbers = {};
  for (const [code, units] of Object.entries(RATINGS.teams)) {
    const best = Object.values(units).flat().sort((a, b) => b.rating - a.rating).find((player) => {
      const row = current.get(player.gsisId);
      return row?.status === "ACT" && (alias[row.team] || row.team) === code && /^\d{1,2}$/.test(row.jersey_number);
    });
    if (!best) throw new Error(`No numbered active player for ${code}`);
    numbers[code] = { number: current.get(best.gsisId).jersey_number, player: best.name, rating: best.rating };
  }
  return { season: RATINGS.season, week, ratingsWeek: RATINGS.predictionWeek, numbers };
}

const numbers = await jerseyNumbers(process.argv[2]);
writeFileSync(new URL("../data/jersey-numbers-2026.js", import.meta.url),
  `// Generated by scripts/makeJerseys.mjs. Do not edit by hand.\nexport default ${JSON.stringify(numbers)};\n`);
const folder = new URL("../public/jerseys/", import.meta.url);
mkdirSync(folder, { recursive: true });
for (const code of Object.keys(TEAMS)) writeFileSync(new URL(`${code}.svg`, folder), jersey(TEAMS[code], numbers.numbers[code].number));
console.log(`${Object.keys(TEAMS).length} jerseys drawn, numbers from week ${numbers.week}`);
