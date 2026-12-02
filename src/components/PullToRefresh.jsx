// Pull-to-refresh for the installed app (see services/pullToRefresh.js).
import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { PULL_TRIGGER, isDownwardPull, isInstalledApp, pullDistance } from "../services/pullToRefresh.js";

// Pulls that start inside these (pop-ups, the team picker) are left alone.
const IGNORE = '[role="dialog"], .team-picker-backdrop, input, textarea, select';

export default function PullToRefresh({ onRefresh, enabled = isInstalledApp() }) {
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const gesture = useRef(null);
  const refreshRef = useRef(onRefresh);
  useEffect(() => { refreshRef.current = onRefresh; }, [onRefresh]);

  useEffect(() => {
    if (!enabled) return undefined;
    const start = (event) => {
      if (refreshing || event.touches.length !== 1 || window.scrollY > 0) { gesture.current = null; return; }
      if (event.target instanceof Element && event.target.closest(IGNORE)) { gesture.current = null; return; }
      const touch = event.touches[0];
      gesture.current = { x: touch.clientX, y: touch.clientY, pulling: false };
    };
    const move = (event) => {
      const g = gesture.current;
      if (!g) return;
      const touch = event.touches[0];
      const dx = touch.clientX - g.x, dy = touch.clientY - g.y;
      if (!g.pulling) {
        if (window.scrollY > 0 || dy < -4) { gesture.current = null; return; }
        if (!isDownwardPull(dx, dy)) return;
        g.pulling = true;
      }
      g.pull = pullDistance(dy);
      setPull(g.pull);
    };
    const end = () => {
      const g = gesture.current;
      gesture.current = null;
      if (!g?.pulling) return;
      if (g.pull >= PULL_TRIGGER) {
        setPull(PULL_TRIGGER);
        setRefreshing(true);
        window.setTimeout(() => refreshRef.current(), 150);
      } else {
        setPull(0);
      }
    };
    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchmove", move, { passive: true });
    window.addEventListener("touchend", end);
    window.addEventListener("touchcancel", end);
    return () => {
      window.removeEventListener("touchstart", start);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", end);
      window.removeEventListener("touchcancel", end);
    };
  }, [enabled, refreshing]);

  if (!enabled || (!pull && !refreshing)) return null;
  const ready = pull >= PULL_TRIGGER;
  return (
    <div className={`pull-refresh${ready ? " is-ready" : ""}${refreshing ? " is-refreshing" : ""}`}
      style={{ transform: `translate(-50%, ${pull - 48}px)` }} role="status"
      aria-label={refreshing ? "Refreshing" : ready ? "Release to refresh" : "Pull to refresh"}>
      <RefreshCw size={20} aria-hidden="true" style={{ transform: refreshing ? undefined : `rotate(${pull * 3}deg)` }} />
    </div>
  );
}
