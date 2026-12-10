/*
 * "It's your turn" alerts for the patient tracker: vibration, sound and a
 * system notification. Every API is feature-detected; nothing here throws.
 *
 * Browser rules this works around:
 * - Chrome/Android ignores navigator.vibrate() until the page has been tapped
 *   at least once in this page load, and ignores it while the tab is hidden.
 *   A notification's own `vibrate` option still works in the background.
 * - Android Chrome forbids `new Notification()`; only a service worker
 *   registration can show one (see public/tracker-sw.js).
 * - Mobile browsers only let audio play later if it was started during a tap.
 * - iPhone Safari has no navigator.vibrate() at all.
 */
// Same file as CALL_SOUND_URL in utils/callSound.js (not imported: that module pulls in Firebase).
const CALL_SOUND_URL = `${import.meta.env.BASE_URL || '/'}sounds/queue-call.mp3`;

export const TURN_VIBRATION_PATTERN = [400, 200, 400, 200, 800];

const STORAGE_KEY = 'trackerAlerts';
const SW_URL = '/tracker-sw.js';
const SW_SCOPE = '/tracker';

export const canVibrate = () =>
  typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';

export const canNotify = () =>
  typeof window !== 'undefined' && 'Notification' in window;

export function readAlertsChoice() {
  try {
    return localStorage.getItem(STORAGE_KEY); // 'enabled' | 'dismissed' | null
  } catch {
    return null;
  }
}

export function saveAlertsChoice(choice) {
  try {
    localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Private mode / blocked storage: the button just shows again next visit.
  }
}

export function vibrate(pattern) {
  if (!canVibrate()) return false;
  try {
    return navigator.vibrate(pattern);
  } catch {
    return false;
  }
}

let callAudio = null;

function getCallAudio() {
  if (!callAudio && typeof Audio !== 'undefined') {
    callAudio = new Audio(CALL_SOUND_URL);
    callAudio.preload = 'auto';
  }
  return callAudio;
}

// Must run inside a tap handler: play-then-pause unlocks later playback.
export function unlockSound() {
  const audio = getCallAudio();
  if (!audio) return;
  try {
    const attempt = audio.play();
    const stop = () => {
      audio.pause();
      audio.currentTime = 0;
    };
    if (attempt && typeof attempt.then === 'function') {
      attempt.then(stop).catch(() => {});
    } else {
      stop();
    }
  } catch {
    // Ignore: the beep fallback in playTurnSound still applies.
  }
}

// Two short tones with Web Audio, used when the sound file cannot play.
function playBeep() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    const context = new AudioContextClass();
    const tone = (frequency, start, duration) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(frequency, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + duration);
    };
    const now = context.currentTime;
    tone(880, now, 0.18);
    tone(1175, now + 0.22, 0.22);
    setTimeout(() => context.close().catch(() => {}), 1000);
  } catch {
    // No sound available.
  }
}

export function playTurnSound() {
  const audio = getCallAudio();
  if (!audio) {
    playBeep();
    return;
  }
  try {
    audio.currentTime = 0;
    const attempt = audio.play();
    if (attempt && typeof attempt.catch === 'function') attempt.catch(playBeep);
  } catch {
    playBeep();
  }
}

export async function registerAlertWorker() {
  try {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return null;
    return await navigator.serviceWorker.register(SW_URL, { scope: SW_SCOPE });
  } catch {
    return null; // e.g. the tunnel does not serve /tracker-sw.js; fall back below.
  }
}

export async function requestNotificationPermission() {
  if (!canNotify()) return 'unsupported';
  try {
    if (Notification.permission !== 'default') return Notification.permission;
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

export async function showTurnNotification(title, options) {
  if (!canNotify() || Notification.permission !== 'granted') return;
  const fullOptions = {
    vibrate: TURN_VIBRATION_PATTERN,
    tag: 'tracker-turn', // renotify throws without a tag
    renotify: true,
    data: { url: window.location.href },
    ...options,
  };
  try {
    const registration =
      'serviceWorker' in navigator
        ? await navigator.serviceWorker.getRegistration(SW_SCOPE)
        : null;
    if (registration) {
      await registration.showNotification(title, fullOptions);
      return;
    }
    new Notification(title, fullOptions); // Desktop browsers without the worker.
  } catch {
    // Android without the worker throws here; the in-page alert still fired.
  }
}
