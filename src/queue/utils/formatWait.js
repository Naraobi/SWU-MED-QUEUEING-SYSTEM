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

// Live countdown text: "4:32", "0:45", "1:05:09".
export function formatCountdown(seconds) {
  const total = Math.max(0, Math.ceil(Number(seconds) || 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}`
    : `${minutes}:${secs}`;
}

// The server's floor for a waiting ticket ("very soon", not a real estimate).
export const SERVER_MIN_WAIT_SECONDS = 30;
// A poll only moves the countdown when it disagrees by more than this.
export const RETARGET_THRESHOLD_SECONDS = 60;

/*
 * Decides the client's "estimated call time" after a poll.
 * Returns the SAME object when nothing real changed, so the countdown keeps
 * running instead of jumping back up to the server value every 5 seconds.
 *
 *   previous: { time, ahead, status } or null
 *   poll:     { serverSeconds, ahead, status, receivedAt }
 *
 * Moves the target when: there is none yet, the number of people ahead or
 * the status changed, or the server differs from the countdown by > 60 s
 * (e.g. est_time was changed). It does not move the target up just because
 * the server's 30-second floor says "very soon" after the countdown ran out.
 */
export function nextCallTarget(previous, poll) {
  const fresh = {
    time: poll.receivedAt + Math.max(0, poll.serverSeconds) * 1000,
    ahead: poll.ahead,
    status: poll.status,
  };

  if (!previous) return fresh;
  if (previous.ahead !== poll.ahead || previous.status !== poll.status) return fresh;

  const counting = (previous.time - poll.receivedAt) / 1000;
  const serverAtFloor =
    poll.serverSeconds <= SERVER_MIN_WAIT_SECONDS && counting <= poll.serverSeconds;

  if (!serverAtFloor && Math.abs(poll.serverSeconds - counting) > RETARGET_THRESHOLD_SECONDS) {
    return fresh;
  }

  return previous;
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
