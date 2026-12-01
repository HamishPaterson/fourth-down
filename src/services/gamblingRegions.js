// Responsible-gambling wording by region. Fourth Down publishes tips and statistics; it takes no
// bets. Each region lists its legal betting age, the rules a reader should know and its free
// help services. Drafted 2026-12-01 from public sources; have it checked before public launch.
//
// The user's region is chosen when they first accept the notice (defaulting from the device's
// time zone) and saved on their account (Supabase user metadata, like the favourite team).

export const GAMBLING_NOTICE_VERSION = 1;
// Accounts created before the notice went live are not asked (owner's decision, 2026-12-01).
// Live from the deploy on 1 Dec 2026, about 8:30 pm Brisbane.
export const GAMBLING_NOTICE_FROM = "2026-12-01T10:30:00Z";
const REGION_KEY = "gamblingRegion";

export const GAMBLING_REGIONS = {
  AU: {
    name: "Australia",
    age: 18,
    rules: [
      "You must be 18 or over to bet. Only use bookmakers licensed in Australia.",
      "Licensed Australian bookmakers can't take credit cards or offer credit, and must let you set a deposit limit.",
      "In-play betting on sport is only legal by phone or in person, not online.",
    ],
    help: [
      { label: "Gambling Help Online", detail: "free, confidential, 24/7", phone: "1800 858 858", href: "https://www.gamblinghelponline.org.au" },
      { label: "BetStop", detail: "the national self-exclusion register: one sign-up blocks every licensed Australian betting site", href: "https://www.betstop.gov.au" },
    ],
  },
  NZ: {
    name: "New Zealand",
    age: 18,
    rules: [
      "You must be 18 or over to bet on sport.",
      "TAB NZ is the only sports bookmaker licensed in New Zealand.",
    ],
    help: [
      { label: "Gambling Helpline", detail: "free, confidential, 24/7", phone: "0800 654 655", href: "https://www.gamblinghelpline.co.nz" },
    ],
  },
  UK: {
    name: "United Kingdom",
    age: 18,
    rules: [
      "You must be 18 or over to bet. Only use bookmakers licensed by the Gambling Commission.",
      "UK bookmakers can't take credit cards and must offer deposit limits and time-outs.",
    ],
    help: [
      { label: "National Gambling Helpline (GamCare)", detail: "free, 24/7", phone: "0808 8020 133", href: "https://www.gamcare.org.uk" },
      { label: "GAMSTOP", detail: "free self-exclusion from every UK-licensed online gambling site", href: "https://www.gamstop.co.uk" },
    ],
  },
  US: {
    name: "United States",
    age: 21,
    rules: [
      "Sports betting is legal only in some states, and the minimum age is 21 in most of them (18 in a few). Check your state's law before you bet.",
      "Only use sportsbooks licensed in the state you are in when you bet.",
    ],
    help: [
      { label: "1-800-GAMBLER", detail: "the national problem gambling helpline, free and confidential, 24/7", phone: "1-800-426-2537", href: "https://www.1800gambler.net" },
    ],
  },
  CA: {
    name: "Canada",
    age: 19,
    rules: [
      "The minimum age is 19 in most provinces and 18 in Alberta, Manitoba and Quebec.",
      "Only use bookmakers licensed in your province (for example iGaming Ontario operators, or your provincial lottery's site).",
    ],
    help: [
      { label: "ConnexOntario", detail: "free, 24/7, for Ontario", phone: "1-866-531-2600", href: "https://www.connexontario.ca" },
      { label: "Responsible Gambling Council", detail: "help lines for every province", href: "https://www.responsiblegambling.org" },
    ],
  },
  OTHER: {
    name: "Somewhere else",
    age: 18,
    rules: [
      "Gambling laws and the legal age differ by country. Only bet where it is legal for you, and only with licensed bookmakers.",
    ],
    help: [
      { label: "Gambling Therapy", detail: "free support worldwide, in many languages", href: "https://www.gamblingtherapy.org" },
    ],
  },
};

// Every region shares the same plain description of what Fourth Down is.
export const ABOUT_OUR_TIPS = [
  "Fourth Down's picks are opinions from a statistical model, not advice or guarantees. They lose often; our full record is on the Results page.",
  "We take no bets and earn nothing when you bet.",
  "Only bet what you can afford to lose, and never chase losses.",
];

export const isRegion = (code) => typeof code === "string" && Object.hasOwn(GAMBLING_REGIONS, code);

// A starting guess from the device's time zone; the user always confirms or changes it.
export function regionFromTimeZone(timeZone) {
  const zone = String(timeZone || "");
  if (/^Australia\//.test(zone)) return "AU";
  if (/^Pacific\/(Auckland|Chatham)$/.test(zone) || zone === "NZ") return "NZ";
  if (/^Europe\/(London|Belfast)$/.test(zone) || zone === "GB") return "UK";
  if (/^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Montreal|Moncton|Whitehorse|Yellowknife|Iqaluit)$/.test(zone)) return "CA";
  if (/^America\/(New_York|Chicago|Denver|Phoenix|Los_Angeles|Anchorage|Detroit|Boise)$/.test(zone) ||
    /^America\/(Indiana|Kentucky|North_Dakota)\//.test(zone) || zone === "Pacific/Honolulu") return "US";
  return "OTHER";
}

export function detectRegion() {
  try { return regionFromTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone); } catch { return "OTHER"; }
}

// Accepted notice saved on the account, or null.
export function accountGamblingNotice(user) {
  const notice = user?.user_metadata?.gambling_notice;
  return notice && Number(notice.version) >= GAMBLING_NOTICE_VERSION && isRegion(notice.region) ? notice : null;
}

// New accounts (created from GAMBLING_NOTICE_FROM) must accept once; older accounts never are asked.
export function needsGamblingNotice(user) {
  if (!user || accountGamblingNotice(user)) return false;
  const created = Date.parse(user.created_at);
  // No creation date: treat as an existing account rather than block someone by mistake.
  return Number.isFinite(created) && created >= Date.parse(GAMBLING_NOTICE_FROM);
}

export function gamblingNoticeRecord(region, now = new Date()) {
  if (!isRegion(region)) throw new Error("Choose your region");
  return { version: GAMBLING_NOTICE_VERSION, region, acceptedAt: now.toISOString() };
}

// The region the footer and Settings use: the account's, else this browser's choice, else a guess.
export function rememberRegion(region) {
  try { if (isRegion(region)) localStorage.setItem(REGION_KEY, region); } catch { /* preference only */ }
}
export function currentRegion(user = null) {
  const fromAccount = accountGamblingNotice(user)?.region || user?.user_metadata?.gambling_region;
  if (isRegion(fromAccount)) return fromAccount;
  try { const saved = localStorage.getItem(REGION_KEY); if (isRegion(saved)) return saved; } catch { /* ignore */ }
  return detectRegion();
}
