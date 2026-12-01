// Responsible-gambling information for the user's region: a footer on every page, a Settings
// section, and the notice new accounts accept once. Fourth Down publishes tips; it takes no bets.
import { useState } from "react";
import { ABOUT_OUR_TIPS, GAMBLING_REGIONS, isRegion } from "../services/gamblingRegions.js";

const regionInfo = (region) => GAMBLING_REGIONS[isRegion(region) ? region : "OTHER"];
const telHref = (phone) => `tel:${String(phone).replace(/[^0-9+]/g, "")}`;

function HelpLink({ item }) {
  return <>
    <a href={item.href} target="_blank" rel="noreferrer">{item.label}</a>
    {item.phone && <> (<a href={telHref(item.phone)}>{item.phone}</a>)</>}
  </>;
}

export function ResponsibleGamblingFooter({ region }) {
  const info = regionInfo(region);
  const [first, ...rest] = info.help;
  return (
    <footer className="responsible-gambling" aria-label="Gambling help">
      <strong>{info.age}+ only.</strong>{" "}
      Fourth Down's tips are opinions built from statistics, not guarantees. Only bet what you can afford to lose.{" "}
      Free help: <HelpLink item={first} />
      {rest.map((item) => <span key={item.label}>{" · "}<HelpLink item={item} /></span>)}.
    </footer>
  );
}

export function RegionSelect({ value, onChange, disabled = false, id = "gambling-region" }) {
  return (
    <label className="gambling-region-select" htmlFor={id}>
      <span>Where do you live?</span>
      <select id={id} value={isRegion(value) ? value : "OTHER"} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        {Object.entries(GAMBLING_REGIONS).map(([code, item]) => <option key={code} value={code}>{item.name}</option>)}
      </select>
    </label>
  );
}

export function RegionGamblingDetails({ region }) {
  const info = regionInfo(region);
  return (
    <ul className="responsible-gambling-list">
      <li><strong>The law where you live</strong>{info.rules.map((rule) => <span key={rule}>{rule}</span>)}</li>
      <li><strong>Talk to someone</strong>
        {info.help.map((item) => <span key={item.label}><HelpLink item={item} />: {item.detail}.</span>)}
      </li>
      <li><strong>What our tips are</strong>{ABOUT_OUR_TIPS.map((line) => <span key={line}>{line}</span>)}</li>
    </ul>
  );
}

export function ResponsibleGamblingSettings({ region, onChangeRegion, saving = false }) {
  return <>
    {onChangeRegion && <RegionSelect value={region} onChange={onChangeRegion} disabled={saving} id="settings-gambling-region" />}
    <RegionGamblingDetails region={region} />
  </>;
}

// The notice a new account accepts once: region, its rules and help, and an age confirmation.
// onAccept(region) is called only when the box is ticked.
export function GamblingNoticeForm({ initialRegion, onAccept, busy = false, submitLabel = "Accept and continue", embedded = false }) {
  const [region, setRegion] = useState(isRegion(initialRegion) ? initialRegion : "OTHER");
  const [agreed, setAgreed] = useState(false);
  const info = regionInfo(region);
  const accept = (
    <label className="gambling-notice-agree">
      <input type="checkbox" name="gamblingNotice" checked={agreed} required onChange={(event) => setAgreed(event.target.checked)} />
      <span>I am {info.age} or over (or the legal betting age where I live, if higher), and I understand Fourth Down's tips
        are not advice and can lose.</span>
    </label>
  );
  const body = <>
    <h2>Before you start: gambling and the law</h2>
    <RegionSelect value={region} onChange={(value) => { setRegion(value); setAgreed(false); }} disabled={busy} />
    <input type="hidden" name="gamblingRegion" value={region} />
    <RegionGamblingDetails region={region} />
    {accept}
  </>;
  if (embedded) return <div className="gambling-notice">{body}</div>;
  return (
    <form className="gambling-notice" onSubmit={(event) => { event.preventDefault(); if (agreed) onAccept(region); }}>
      {body}
      <button className="primary" type="submit" disabled={busy || !agreed}>{submitLabel}</button>
    </form>
  );
}
