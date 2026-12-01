// Responsible-gambling information shown on every page and in Settings. Fourth Down publishes
// tips and statistics; it takes no bets. These are the national Australian services.

export const GAMBLING_HELP = {
  phone: "1800 858 858",
  phoneHref: "tel:1800858858",
  site: "https://www.gamblinghelponline.org.au",
  betStop: "https://www.betstop.gov.au",
};

export function ResponsibleGamblingFooter() {
  return (
    <footer className="responsible-gambling" aria-label="Gambling help">
      <strong>18+ only.</strong>{" "}
      Fourth Down's tips are opinions built from statistics, not guarantees. Only bet what you can afford to lose.{" "}
      Free, confidential help 24/7: <a href={GAMBLING_HELP.phoneHref}>{GAMBLING_HELP.phone}</a> or{" "}
      <a href={GAMBLING_HELP.site} target="_blank" rel="noreferrer">Gambling Help Online</a>.{" "}
      Block yourself from every Australian betting site with{" "}
      <a href={GAMBLING_HELP.betStop} target="_blank" rel="noreferrer">BetStop</a>.
    </footer>
  );
}

export function ResponsibleGamblingSettings() {
  return (
    <ul className="responsible-gambling-list">
      <li>
        <strong>Talk to someone</strong>
        <span>Gambling Help Online is free and confidential, any time: call <a href={GAMBLING_HELP.phoneHref}>{GAMBLING_HELP.phone}</a> or
          chat at <a href={GAMBLING_HELP.site} target="_blank" rel="noreferrer">gamblinghelponline.org.au</a>.</span>
      </li>
      <li>
        <strong>Take a break from betting</strong>
        <span><a href={GAMBLING_HELP.betStop} target="_blank" rel="noreferrer">BetStop</a> is the national self-exclusion
          register: one sign-up blocks you from every licensed Australian betting site for 3 months to life.</span>
      </li>
      <li>
        <strong>Set limits with your bookmaker</strong>
        <span>Every licensed Australian bookmaker must let you set a deposit limit. Set it before you bet, not after a loss.</span>
      </li>
      <li>
        <strong>What our tips are</strong>
        <span>Fourth Down's picks come from a statistical model and lose often. Our own record is on the Results page.
          We take no bets and earn nothing when you bet.</span>
      </li>
    </ul>
  );
}
