/*
 * Display text for an estimated wait given in seconds.
 *   under 60 s   -> "~45 sec"
 *   1-59 min     -> "~7 min"
 *   60+ min      -> "~1 hr 10 min"
 * Same rules as formatWaitSeconds in server/services/waitTimeEstimator.js.
 */
export function formatWait(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return `~${total} sec`;
  const minutes = Math.max(1, Math.round(total / 60));
  if (minutes < 60) return `~${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `~${hours} hr ${rest} min` : `~${hours} hr`;
}

// Seconds from an API payload: prefers *_seconds, falls back to *_minutes.
export function readWaitSeconds(secondsValue, minutesValue) {
  if (secondsValue !== null && secondsValue !== undefined && secondsValue !== '') {
    const seconds = Number(secondsValue);
    if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds));
  }
  if (minutesValue !== null && minutesValue !== undefined && minutesValue !== '') {
    const minutes = Number(minutesValue);
    if (Number.isFinite(minutes)) return Math.max(0, Math.round(minutes * 60));
  }
  return null;
}
