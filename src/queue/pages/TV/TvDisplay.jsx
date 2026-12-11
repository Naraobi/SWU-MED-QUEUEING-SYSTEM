import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Monitor,
  Video,
  UploadCloud,
  FileVideo,
  RefreshCw,
  Trash2,
  Check,
  Zap,
  Megaphone,
  Volume2,
} from 'lucide-react';

import {
  getKiosks,
  getPatientDepartments,
  getTerminals,
} from '../../services/backendApi';
import { fetchQueueState } from '../../services/api';
import Logo from '../../components/Logo';
import logoTransparent from '../../../assets/logo-transparent.png';
import { usePatientBranding } from '../../services/patientBranding';

import { getFirestore, doc, onSnapshot } from 'firebase/firestore';
import { auth } from '../../../firebase';

import {
  attachVideo,
  enable as enableAnnouncer,
  cancelAnnouncements,
} from '../../services/announcer';
import {
  playCallSound,
  preloadCallSound,
  unlockCallSound,
  useCallSoundBlocked,
  useCallSoundMode,
} from '../../utils/callSound';
import { useLanguage } from '../../services/language';
import { joinDepartment, onQueueUpdated } from '../../services/socketService';

/*
 * SWUMed TV Display — one screen per kiosk.
 *
 *   /display?kiosk=<kiosk_id>
 *
 * Left: a card per department showing who is being served and who is next.
 * Right: the lobby information video. Until one is uploaded, the upload
 * panel is shown instead.
 *
 * The chosen video is stored in this browser (IndexedDB), so it survives a
 * refresh or a power cut without needing a server.
 */

const POLL_MS = 5000;
const SETTINGS_KEY = 'swumed_tv_video_settings';

// The left grid shows up to this many departments at once. A longer list
// rotates through pages instead of overflowing the screen.
const TV_PAGE_SIZE = 8;
const TV_PAGE_ROTATE_MS = 10000;

// How much of the split the VIDEO panel takes, as a percentage.
// Set from Admin Settings -> Lobby TV Video, saved at
// kiosks/<kioskId>/settings/tvLayout. 25-75, default 50.
const DEFAULT_VIDEO_WIDTH = 50;
const VIDEO_WIDTH_MIN = 25;
const VIDEO_WIDTH_MAX = 75;

function clampVideoWidth(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_VIDEO_WIDTH;
  return Math.min(VIDEO_WIDTH_MAX, Math.max(VIDEO_WIDTH_MIN, Math.round(n)));
}

const layoutOverrideKey = (kioskId) => `swu-tv-layout-override-${kioskId}`;

const tvLayoutDoc = (kioskId) =>
  doc(getFirestore(auth.app), 'kiosks', String(kioskId), 'settings', 'tvLayout');

/*
 * Equal-height grid that always fills its whole area, no gaps and no scroll:
 *   n = 1      -> 1 column x 1 row
 *   n = 2      -> 1 column x 2 rows (stacked)
 *   n odd, 2col-> the last card spans both columns
 * Columns are 1 for one or two departments, otherwise 2; rows fill out the
 * rest so every card stretches to fill its row.
 */
function gridFor(count) {
  const columns = count === 1 || count === 2 ? 1 : 2;
  const rows = Math.max(1, Math.ceil(count / columns));
  const spanLast = columns === 2 && count % 2 === 1;
  return { columns, rows, spanLast };
}

// Waiting chips per lane: 3 for 1-2 departments, 2 for 3-4, 1 for 5+.
function waitingRowsFor(count) {
  if (count <= 2) return 3;
  if (count <= 4) return 2;
  return 1;
}

// Uploading is done from Admin / Super Admin Settings -> Lobby TV Video.
// Set to true to bring the local upload panel (and "Replace video") back on
// this screen. The panel and the IndexedDB code stay in this file either way.
const SHOW_TV_UPLOAD_PANEL = false;

/* ---------------------------------------------------------------
   Video storage (IndexedDB) — a TV should not lose its video on reboot
--------------------------------------------------------------- */

const DB_NAME = 'swumed-tv';
const STORE = 'video';

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveVideo(kioskId, record) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(record, kioskId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function loadVideo(kioskId) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).get(kioskId);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
}

async function removeVideo(kioskId) {
  const db = await openDb();
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(kioskId);
    tx.oncomplete = () => resolve();
  });
}

/* ---------------------------------------------------------------
   Shared lobby video (Firebase) - set from Admin Settings, plays on every
   TV on any device. When present it takes priority over the video saved in
   this browser.
--------------------------------------------------------------- */

function normalizeTvVideos(data) {
  if (Array.isArray(data?.videos)) return data.videos.filter((video) => video?.url);
  if (data?.url) {
    return [{ id: 'legacy', name: data.name, url: data.url, uploaded_at: data.updated_at }];
  }
  return [];
}

// Deterministic shuffle, so one pass plays every video once in a random order.
function seededShuffle(list, seed, avoidFirstId) {
  const items = [...list];
  let state = seed >>> 0;

  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }

  // Do not repeat the video that just played at the start of a new pass.
  if (items.length > 1 && avoidFirstId && items[0].id === avoidFirstId) {
    [items[0], items[1]] = [items[1], items[0]];
  }

  return items;
}

/*
 * The DEFAULT video is the first one uploaded. It plays whenever nothing else
 * is chosen.
 * mode 'single'   -> play the video chosen in Admin Settings (default if none)
 * mode 'playlist' -> play the ticked videos (selectedIds; all when never set),
 *                    in order or random (shuffle); default if none are ticked
 * loop            -> repeat the video, or restart the list after the last one
 */
function useSharedLobbyVideo(kioskId) {
  const [data, setData] = useState(null);
  // Set only when the Firestore read FAILS (an empty document is not an error).
  const [readError, setReadError] = useState(null);
  const [index, setIndex] = useState(0);
  // Random order for shuffle. It only changes at the end of a pass, so other
  // settings changes never reorder or restart the video that is playing.
  const [order, setOrder] = useState(() => ({ seed: Math.floor(Math.random() * 1e9), avoid: null }));

  useEffect(() => {
    if (!kioskId) return undefined;
    setData(null);

    return onSnapshot(
      doc(getFirestore(auth.app), 'kiosks', String(kioskId), 'settings', 'tvVideo'),
      (snap) => {
        setReadError(null);
        setData(snap.exists() ? snap.data() : null);
      },
      (error) => {
        console.warn('Lobby video settings could not be read:', error?.code || '', error?.message || error);
        setReadError(error || true);
        setData(null);
      }
    );
  }, [kioskId]);

  const loop = data?.loop ?? true;
  const muted = data?.muted ?? true;
  const shuffle = data?.shuffle ?? false;

  // This screen's own choice (never written to Firestore). It overrides the
  // admin's choice here only, until "Follow admin choice" clears it.
  const overrideKey = `swu-tv-video-override-${kioskId}`;
  const [overrideId, setOverrideId] = useState(null);

  useEffect(() => {
    try {
      setOverrideId(localStorage.getItem(overrideKey) || null);
    } catch {
      setOverrideId(null);
    }
  }, [overrideKey]);

  const chooseVideo = useCallback(
    (videoId) => {
      setOverrideId(videoId || null);
      try {
        if (videoId) localStorage.setItem(overrideKey, videoId);
        else localStorage.removeItem(overrideKey);
      } catch {
        // Storage unavailable; the choice just lasts until the page reloads.
      }
    },
    [overrideKey]
  );

  const allVideos = useMemo(() => normalizeTvVideos(data), [data]);

  // A chosen video that no longer exists is dropped.
  const overrideVideo = overrideId ? allVideos.find((video) => video.id === overrideId) : null;
  useEffect(() => {
    if (data && overrideId && !overrideVideo) chooseVideo(null);
  }, [data, overrideId, overrideVideo, chooseVideo]);

  const queue = useMemo(() => {
    const videos = normalizeTvVideos(data);
    const fallback = videos[0] ? [videos[0]] : []; // the default video

    if (overrideVideo) return [overrideVideo];

    if (data?.mode !== 'playlist') {
      const one = videos.find((video) => video.id === data?.activeId) || videos[0];
      return one ? [one] : [];
    }

    const picked = Array.isArray(data?.selectedIds)
      ? videos.filter((video) => data.selectedIds.includes(video.id))
      : videos;
    const base = picked.length ? picked : fallback;

    return shuffle ? seededShuffle(base, order.seed, order.avoid) : base;
  }, [data, order, shuffle, overrideVideo]);

  // Start from the first video whenever the list or the order changes.
  const queueKey = queue.map((video) => video.id).join(',');
  useEffect(() => setIndex(0), [queueKey]);

  const current = queue.length ? queue[Math.min(index, queue.length - 1)] : null;

  // The version suffix makes the TV fetch a replaced video instead of
  // replaying a cached copy of an old one at the same address.
  const url = useMemo(() => {
    if (!current?.url) return null;
    return `${current.url}${current.url.includes('?') ? '&' : '?'}v=${encodeURIComponent(current.uploaded_at || '')}`;
  }, [current]);

  // Playlist: move to the next video; after the last one restart (and
  // reshuffle) if looping.
  const onEnded = useCallback(() => {
    if (queue.length <= 1) return;

    if (index + 1 < queue.length) {
      setIndex(index + 1);
    } else if (loop) {
      setIndex(0);
      if (shuffle) {
        setOrder({ seed: Math.floor(Math.random() * 1e9), avoid: current?.id ?? null });
      }
    }
  }, [queue.length, index, loop, shuffle, current]);

  return {
    url,
    name: current?.name || null,
    settings: { loop, muted },
    // One video repeats by itself; a playlist advances through onEnded instead.
    nativeLoop: queue.length <= 1 ? loop : false,
    onEnded,
    videos: allVideos,
    currentId: current?.id ?? null,
    overrideId: overrideVideo ? overrideVideo.id : null,
    chooseVideo,
    readError,
  };
}

/* ---------------------------------------------------------------
   helpers
--------------------------------------------------------------- */

function isPriority(ticket) {
  if (!ticket) return false;
  return (
    Boolean(ticket.isPriority || ticket.is_priority) ||
    String(ticket.id || '').toUpperCase().startsWith('P-')
  );
}

function formatSize(bytes) {
  if (!bytes) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1024
    ? `${(mb / 1024).toFixed(1)} GB`
    : `${mb.toFixed(1)} MB`;
}

function readSettings() {
  try {
    return {
      loop: true,
      muted: true,
      ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'),
    };
  } catch {
    return { loop: true, muted: true };
  }
}

/* ---------------------------------------------------------------
   Clock
--------------------------------------------------------------- */

function useClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/* ---------------------------------------------------------------
   Live queue for every department on this kiosk
--------------------------------------------------------------- */

function useKioskQueue(kioskId) {
  const [state, setState] = useState({ loading: true, error: null, departments: [] });
  const terminals = useRef(new Map());
  const loadingNow = useRef(false);

  const load = useCallback(async () => {
    if (!kioskId) return;

    // A slow or hanging server must not pile up a new round of requests every
    // poll: skip this tick while the previous one is still running.
    if (loadingNow.current) return;
    loadingNow.current = true;

    try {
      if (terminals.current.size === 0) {
        const rows = await getTerminals().catch(() => []);
        (Array.isArray(rows) ? rows : rows?.data || []).forEach((t) => {
          const id = t.counter_id || t.id;
          if (id) terminals.current.set(String(id), t.counter_number ?? '');
        });
      }

      const list = await getPatientDepartments(kioskId);

      const results = await Promise.all(
        (Array.isArray(list) ? list : [])
          .filter((d) => d.prefix)
          // A stable order, so cards keep their place between polls even
          // though the server may return the list in a different order.
          .sort(
            (a, b) =>
              String(a.name || '').localeCompare(String(b.name || '')) ||
              String(a.department_id || a.prefix || '').localeCompare(
                String(b.department_id || b.prefix || '')
              )
          )
          .map(async (department) => {
            try {
              const queue = await fetchQueueState(department.prefix);
              return { department, queue };
            } catch {
              return { department, queue: { waitingQueue: [], currentlyServing: null } };
            }
          })
      );

      setState({
        loading: false,
        error: null,
        departments: results.map(({ department, queue }) => {
          const serving = queue.currentlyServing;
          const waiting = queue.waitingQueue || [];

          return {
            id: department.department_id || department.prefix,
            name: department.name || 'Department',
            code: department.prefix || '',
            serving,
            servingTerminal: serving?.counterId
              ? terminals.current.get(String(serving.counterId))
              : null,
            priority: waiting.filter(isPriority),
            regular: waiting.filter((t) => !isPriority(t)),
          };
        }),
      });
    } catch (error) {
      setState((prev) => ({ ...prev, loading: false, error: error?.message || 'Unable to load the queue.' }));
    } finally {
      loadingNow.current = false;
    }
  }, [kioskId]);

  useEffect(() => {
    if (!kioskId) return undefined;
    let cancelled = false;

    async function setup() {
      await load();
      if (cancelled) return;

      try {
        const list = await getPatientDepartments(kioskId);
        (Array.isArray(list) ? list : [])
          .filter((d) => d?.prefix)
          .forEach((d) => joinDepartment(d.prefix));
      } catch {
        // Non-fatal: polling still keeps data fresh.
      }
    }

    setup();
    const timer = setInterval(load, POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [kioskId, load]);

  useEffect(() => {
    if (!kioskId) return undefined;

    const unsubscribe = onQueueUpdated(() => {
      // Re-fetch immediately when staff calls/recalls/completes/etc.
      load();
    });

    return unsubscribe;
  }, [kioskId, load]);

  return state;
}

/* ---------------------------------------------------------------
   Spoken announcement when a new number is called
--------------------------------------------------------------- */

/*
 * callSignature()
 *
 * Identifies a CALL, not a ticket. A recall re-announces the SAME ticket, so
 * keying on the ticket id alone makes the second call look like one already
 * seen - which is exactly why pressing Recall on the staff terminal did
 * nothing on the TV. Folding the call timestamps and the recall counter into
 * the key gives a recall a new signature for the same ticket.
 *
 * FOR THE BACKEND TEAM: this needs POST /staff-queue/recall/:prefix to move at
 * least one of called_at, recalled_at or recall_count. If the recall endpoint
 * changes nothing on the row, the TV has no way to know a recall happened.
 */
function callSignature(serving, terminal) {
  return [
    serving.uniqueKey || serving.id,
    serving.calledAt ?? '',
    serving.recalledAt ?? '',
    serving.recallCount ?? '',
    terminal ?? '',
  ].join('|');
}

function useAnnouncer(departments, mode) {
  const [enabled, setEnabled] = useState(false);
  const [latest, setLatest] = useState(null);

  // The saved mode can change while the TV is running; read it at call time
  // instead of restarting the effect below.
  const modeRef = useRef(mode);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  // Signatures already announced, plus the tickets behind them. A ticket seen
  // before that arrives under a NEW signature is a recall rather than a call.
  const seen = useRef(new Set());
  const seenTickets = useRef(new Set());
  const primed = useRef(false);

  useEffect(() => {
    const calls = departments
      .filter((d) => d.serving)
      .map((d) => ({
        key: callSignature(d.serving, d.servingTerminal),
        ticket: d.serving.uniqueKey || d.serving.id,
        number: d.serving.id,
        terminal: d.servingTerminal,
      }));

    if (!primed.current) {
      calls.forEach((c) => {
        seen.current.add(c.key);
        seenTickets.current.add(c.ticket);
      });
      primed.current = true;
      return;
    }

    const announcements = calls
      .filter((c) => !seen.current.has(c.key))
      .map((c) => {
        const recall = seenTickets.current.has(c.ticket);

        seen.current.add(c.key);
        seenTickets.current.add(c.ticket);

        return { ...c, recall };
      });

    if (announcements.length === 0) return;

    setLatest(announcements[announcements.length - 1]);

    // What plays depends on the kiosk's call sound: nothing, the chime, or the
    // chime then the number (chimed, spoken twice, queued so calls never overlap).
    announcements.forEach((call) =>
      playCallSound(modeRef.current, call.number, { terminal: call.terminal })
    );
  }, [departments, enabled]);

  // Stop anything mid-sentence if the screen is closed.
  useEffect(() => () => cancelAnnouncements(), []);

  return {
    enabled,
    enable: () => {
      enableAnnouncer();
      unlockCallSound();
      setEnabled(true);
    },
    latest,
  };
}

/* =========================================================
   DEPARTMENT CARD
========================================================= */

function QueueChip({ ticket, priority }) {
  return (
    <div
      className={`shrink-0 rounded-md px-3.5 py-1.5 text-center font-bold text-[clamp(0.8rem,1vw,1.15rem)] ${
        priority
          ? 'bg-[#FBF1F1] text-[#9D0A0E]'
          : 'bg-[#EFF4FA] text-[#1F2937]'
      }`}
    >
      {ticket.id}
    </div>
  );
}

/*
 * One waiting lane (Priority or Regular).
 *
 * The header is fixed height; only the chip list grows, and it clips rather
 * than spilling, so a busy department can never push a ticket outside the
 * card. Whatever does not fit is counted instead of being silently dropped.
 */
function QueueLane({ label, tickets, priority, waitingRows }) {
  const next = tickets[0]?.id || '\u2014';
  const rows = tickets.slice(1, waitingRows + 1);
  const hidden = Math.max(0, tickets.length - waitingRows - 1);

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div
        className={`shrink-0 rounded-md border px-3 py-2 text-center ${
          priority
            ? 'border-[#F0DADA] bg-[#FBF1F1]'
            : 'border-[#E5E7EB] bg-[#EFF4FA]'
        }`}
      >
        <span
          className={`inline-block rounded px-2 py-0.5 text-[clamp(0.7rem,0.85vw,0.95rem)] font-bold uppercase text-white ${
            priority ? 'bg-[#9D0A0E]' : 'bg-[#1F2937]'
          }`}
        >
          {label}
        </span>

        <p className="mt-1 truncate text-[clamp(0.72rem,0.88vw,1rem)] text-[#4B5563]">
          Next:{' '}
          <span className={`font-bold ${priority ? 'text-[#9D0A0E]' : 'text-[#1F2937]'}`}>
            {next}
          </span>
        </p>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
        {rows.map((ticket) => (
          <QueueChip
            key={ticket.uniqueKey || ticket.id}
            ticket={ticket}
            priority={priority}
          />
        ))}

        {hidden > 0 && (
          <p className="shrink-0 text-center text-[clamp(0.6rem,0.75vw,0.85rem)] font-medium text-[#9CA3AF]">
            +{hidden} more waiting
          </p>
        )}
      </div>
    </div>
  );
}

function DepartmentCard({ department, waitingRows, bigNumber, span }) {
  const { name, code, serving, servingTerminal, priority, regular } = department;

  return (
    <div
      style={span ? { gridColumn: '1 / -1' } : undefined}
      className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-[#E5E7EB] bg-white p-5 shadow-sm"
    >
      <div className="flex shrink-0 items-center justify-between gap-2">
        <p className="truncate font-bold uppercase tracking-wide text-[#1F2937] text-[clamp(0.85rem,1.15vw,1.25rem)]">
          {name}
        </p>
        {code && (
          <span className="shrink-0 rounded bg-[#F1F3F5] px-2 py-0.5 text-[clamp(0.7rem,0.88vw,1rem)] font-medium text-[#9CA3AF]">
            {code}
          </span>
        )}
      </div>

      {/* now serving - keyed on the call so a recall re-animates the number */}
      <div
        key={serving ? callSignature(serving, servingTerminal) : 'idle'}
        className={`mt-3 shrink-0 rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] px-4 py-3 text-center ${
          serving ? 'swu-pop' : ''
        }`}
      >
        <p className="text-[clamp(0.7rem,0.9vw,1rem)] font-semibold uppercase tracking-wide text-[#9CA3AF]">
          Now Serving
        </p>

        <p
          className={`mt-1 font-extrabold leading-none ${
            bigNumber
              ? 'text-[clamp(2.5rem,4.5vw,5rem)]'
              : 'text-[clamp(2rem,3.2vw,3.5rem)]'
          } ${serving ? 'text-[#9D0A0E]' : 'text-[#D1D5DB]'}`}
        >
          {serving?.id || '---'}
        </p>

        <p className="mt-1.5 text-[clamp(0.78rem,1vw,1.15rem)] text-[#4B5563]">
          {serving
            ? servingTerminal
              ? `\u2192 Proceed to Terminal ${servingTerminal}`
              : '\u2192 Proceed to the counter'
            : 'No patient is being served'}
        </p>
      </div>

      <p className="mt-3 shrink-0 text-center text-[clamp(0.7rem,0.9vw,1rem)] font-semibold uppercase tracking-wide text-[#9CA3AF]">
        Waiting Queue
      </p>

      {/* next up, split by lane */}
      {/*
        The two lanes take whatever height is left and clip inside the card.
        Without min-h-0 + overflow-hidden the chips are drawn PAST the card's
        rounded border and the grid slices them in half - that was the bug.
      */}
      <div className="mt-2.5 grid min-h-0 flex-1 grid-cols-2 gap-2.5">
        <QueueLane label="Priority" tickets={priority} priority waitingRows={waitingRows} />
        <QueueLane label="Regular" tickets={regular} priority={false} waitingRows={waitingRows} />
      </div>
    </div>
  );
}

/* =========================================================
   VIDEO UPLOAD PANEL
========================================================= */

function UploadPanel({ onPublish, settings, setSettings, error }) {
  const [file, setFile] = useState(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);

  function choose(selected) {
    if (!selected) return;
    setFile(selected);
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex items-start gap-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FBF1F1] text-[#9D0A0E]">
          <Video size={16} />
        </span>
        <div>
          <p className="text-sm font-bold text-[#1F2937]">Upload Information Video</p>
          <p className="text-xs text-[#4B5563]">
            Select a video file to broadcast on the Lobby TV Display
          </p>
        </div>
      </div>

      {/* drop zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          choose(e.dataTransfer.files?.[0]);
        }}
        className={`flex flex-1 flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors ${
          dragging ? 'border-[#9D0A0E] bg-[#FBF1F1]' : 'border-[#E5E7EB] bg-white'
        }`}
      >
        <UploadCloud size={56} className="text-[#9D0A0E]" />

        <p className="mt-3 text-sm font-bold text-[#1F2937]">
          Drag and Drop Video file here
        </p>

        <p className="mt-1 max-w-sm text-xs text-[#4B5563]">
          Supported formats: MP4, WebM (1080p recommended, max 500MB)
        </p>

        <p className="my-2 text-xs font-semibold text-[#9CA3AF]">OR</p>

        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          className="swu-press rounded-md border border-[#F0DADA] bg-white px-5 py-2 text-xs font-bold uppercase tracking-wide text-[#9D0A0E] transition-colors hover:bg-[#FBF1F1]"
        >
          Browse
        </button>

        <input
          ref={inputRef}
          type="file"
          accept="video/mp4,video/webm"
          className="hidden"
          onChange={(e) => choose(e.target.files?.[0])}
        />
      </div>

      {/* chosen file */}
      {file && (
        <div className="rounded-lg border border-[#E5E7EB] bg-white p-3">
          <div className="flex items-center gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-[#F1F3F5] text-[#4B5563]">
              <FileVideo size={15} />
            </span>

            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 truncate text-xs font-semibold text-[#1F2937]">
                {file.name}
                <Check size={12} className="shrink-0 text-emerald-600" />
              </p>
              <p className="text-xs text-[#9CA3AF]">
                {formatSize(file.size)} &middot; Ready
              </p>
            </div>

            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="swu-press flex items-center gap-1 text-xs font-medium text-[#4B5563] transition-colors hover:text-[#9D0A0E]"
            >
              <RefreshCw size={12} />
              Replace
            </button>

            <button
              type="button"
              onClick={() => setFile(null)}
              aria-label="Remove file"
              className="swu-press rounded p-1 text-[#9CA3AF] transition-colors hover:text-[#9D0A0E]"
            >
              <Trash2 size={14} />
            </button>
          </div>

          <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[#F1F3F5]">
            <div className="h-full w-full rounded-full bg-[#9D0A0E]" />
          </div>
        </div>
      )}

      {/* settings */}
      <div className="rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] p-3">
        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-[#4B5563]">
          Video Display Settings
        </p>

        <div className="grid gap-2 sm:grid-cols-2">
          {[
            { key: 'loop', title: 'Loop playback', caption: 'Replay continuously on lobby screen' },
            { key: 'muted', title: 'Audio mute on display', caption: 'Recommended for waiting lobby' },
          ].map(({ key, title, caption }) => (
            <label
              key={key}
              className="flex cursor-pointer items-start gap-2 rounded-md border border-[#E5E7EB] bg-white p-2.5"
            >
              <input
                type="checkbox"
                checked={settings[key]}
                onChange={(e) =>
                  setSettings({ ...settings, [key]: e.target.checked })
                }
                className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#9D0A0E]"
              />
              <span>
                <span className="block text-xs font-semibold text-[#1F2937]">{title}</span>
                <span className="block text-xs text-[#9CA3AF]">{caption}</span>
              </span>
            </label>
          ))}
        </div>

        <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-[#E5E7EB] bg-white p-2.5">
          <span>
            <span className="block text-xs text-[#9CA3AF]">Scheduling</span>
            <span className="flex items-center gap-1 text-xs font-semibold text-[#1F2937]">
              <Zap size={11} className="text-[#9D0A0E]" />
              Immediate Broadcast
            </span>
          </span>

          <span className="rounded bg-[#EFF4FA] px-2 py-1 text-xs font-medium text-[#4B5563]">
            Live TV-DISP-01
          </span>
        </div>
      </div>

      {error && (
        <p className="rounded-lg border border-[#F0DADA] bg-[#FBF1F1] px-3 py-2 text-xs text-[#9D0A0E]">
          {error}
        </p>
      )}

      <div className="flex items-center justify-end gap-2 border-t border-[#E5E7EB] pt-3">
        <button
          type="button"
          onClick={() => setFile(null)}
          className="swu-press rounded-md border border-[#E5E7EB] bg-white px-4 py-2 text-xs font-medium text-[#4B5563] transition-colors hover:bg-[#F1F3F5]"
        >
          Cancel
        </button>

        <button
          type="button"
          disabled={!file}
          onClick={() => onPublish(file)}
          className="swu-press flex items-center gap-1.5 rounded-md bg-[#9D0A0E] px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-[#7D080B] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <UploadCloud size={13} />
          Upload &amp; Publish to TV
        </button>
      </div>
    </div>
  );
}

/* =========================================================
   TV DISPLAY
========================================================= */

function KioskPicker() {
  const [, setParams] = useSearchParams();
  const [kiosks, setKiosks] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    getKiosks()
      .then((rows) => setKiosks(Array.isArray(rows) ? rows : []))
      .catch((e) => setError(e?.message || 'Unable to load kiosks.'));
  }, []);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F8F9FA] px-6">
      <div className="w-full max-w-md rounded-2xl border border-[#E5E7EB] bg-white p-8 shadow-sm">
        <div className="flex items-center gap-3">
          <Monitor size={20} className="text-[#9D0A0E]" />
          <h1 className="text-lg font-bold text-[#1F2937]">Choose a kiosk for this TV</h1>
        </div>
        <p className="mt-1 text-sm text-[#4B5563]">
          Each TV shows the queue for one kiosk. Bookmark the page after choosing.
        </p>

        {error && <p className="mt-4 text-sm text-[#9D0A0E]">{error}</p>}
        {!kiosks && !error && <p className="mt-4 text-sm text-[#9CA3AF]">Loading kiosks...</p>}

        <div className="mt-5 space-y-2">
          {kiosks?.map((k) => (
            <button
              key={k.kiosk_id}
              type="button"
              onClick={() => setParams({ kiosk: k.kiosk_id })}
              className="swu-press flex w-full items-center justify-between rounded-lg border border-[#E5E7EB] px-4 py-3 text-left text-sm font-semibold text-[#1F2937] transition hover:border-[#9D0A0E] hover:bg-[#FBF1F1]"
            >
              {k.name}
              <ArrowRight size={16} className="text-[#9CA3AF]" />
            </button>
          ))}
          {kiosks && kiosks.length === 0 && (
            <p className="text-sm text-[#9CA3AF]">No kiosks found.</p>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------
   Empty state for the video card: nothing to play yet.
   Plain text only - this is a public screen, so nothing is clickable.
--------------------------------------------------------------- */

function useKioskName(kioskId, enabled) {
  const [name, setName] = useState('');

  useEffect(() => {
    if (!kioskId || !enabled) return undefined;

    let cancelled = false;

    getKiosks()
      .then((rows) => {
        const kiosk = (Array.isArray(rows) ? rows : []).find(
          (item) => String(item.kiosk_id) === String(kioskId)
        );

        if (!cancelled && kiosk?.name) setName(kiosk.name);
      })
      .catch(() => {
        // The short ID below is shown instead.
      });

    return () => {
      cancelled = true;
    };
  }, [kioskId, enabled]);

  return name;
}

/* ---------------------------------------------------------------
   Adjustable split between the departments and the video panel.

   Priority: this screen's local override (set by the optional on-screen
   adjuster in edit mode) wins here only; otherwise the admin's value from
   Firestore (kiosks/<id>/settings/tvLayout); otherwise the 50% default.
--------------------------------------------------------------- */

function useTvLayout(kioskId) {
  // The value is kept with the kiosk it was read for, so a different kiosk
  // never briefly shows the previous one's width.
  const [remote, setRemote] = useState({ kioskId: null, value: null });
  const [override, setOverride] = useState(null);

  useEffect(() => {
    if (!kioskId) return undefined;

    return onSnapshot(
      tvLayoutDoc(kioskId),
      (snap) => {
        const raw = snap.exists() ? snap.data()?.videoWidthPercent : null;
        setRemote({ kioskId: String(kioskId), value: raw == null ? null : clampVideoWidth(raw) });
      },
      () => setRemote({ kioskId: String(kioskId), value: null })
    );
  }, [kioskId]);

  useEffect(() => {
    if (!kioskId) {
      setOverride(null);
      return;
    }

    try {
      const raw = localStorage.getItem(layoutOverrideKey(kioskId));
      setOverride(raw == null ? null : clampVideoWidth(raw));
    } catch {
      setOverride(null);
    }
  }, [kioskId]);

  const saveOverride = useCallback(
    (value) => {
      const next = clampVideoWidth(value);
      setOverride(next);
      try {
        localStorage.setItem(layoutOverrideKey(kioskId), String(next));
      } catch {
        // Storage blocked; the choice just lasts until the page reloads.
      }
    },
    [kioskId]
  );

  const clearOverride = useCallback(() => {
    setOverride(null);
    try {
      localStorage.removeItem(layoutOverrideKey(kioskId));
    } catch {
      /* ignore */
    }
  }, [kioskId]);

  const remoteValue = remote.kioskId === String(kioskId) ? remote.value : null;

  return {
    value: override ?? remoteValue ?? DEFAULT_VIDEO_WIDTH,
    override,
    saveOverride,
    clearOverride,
  };
}

// Below this width the split is ignored and the two sections stack instead.
function useNarrowScreen(max = 900) {
  const [narrow, setNarrow] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < max
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const query = window.matchMedia(`(max-width: ${max - 1}px)`);
    const update = () => setNarrow(query.matches);

    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [max]);

  return narrow;
}

/*
 * More than TV_PAGE_SIZE departments are shown in pages of 8, rotating every
 * 10 seconds with a short fade. A shorter list never rotates.
 */
function useDepartmentPaging(total) {
  const pageCount = Math.max(1, Math.ceil(total / TV_PAGE_SIZE));
  const [step, setStep] = useState(0);
  const [fading, setFading] = useState(false);

  useEffect(() => {
    if (pageCount <= 1) return undefined;

    let fadeTimer;
    const timer = setInterval(() => {
      setFading(true);
      fadeTimer = setTimeout(() => {
        setStep((current) => current + 1);
        setFading(false);
      }, 200);
    }, TV_PAGE_ROTATE_MS);

    return () => {
      clearInterval(timer);
      clearTimeout(fadeTimer);
    };
  }, [pageCount]);

  // The page is derived, so a shrinking list can never point past the end.
  return { page: step % pageCount, pageCount, fading };
}

function NoLobbyVideoGuide({ kioskLabel, failed, tr }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-[#F8F9FA] px-8 text-center">
      <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[#FBF1F1] text-[#9D0A0E]">
        <Video size={30} />
      </span>

      <h2 className="text-xl font-bold text-[#1F2937]">{tr('tvGuide.title')}</h2>

      <p className="max-w-md text-sm leading-6 text-[#4B5563]">{tr('tvGuide.body')}</p>

      <p className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-[#4B5563] ring-1 ring-[#E5E7EB]">
        {tr('tvGuide.kiosk', { name: kioskLabel })}
      </p>

      <p className="max-w-md text-xs text-[#9CA3AF]">{tr('tvGuide.hint')}</p>

      {failed && <p className="text-xs text-[#9CA3AF]">{tr('tvGuide.error')}</p>}
    </div>
  );
}

export default function TvDisplay() {
  const [params] = useSearchParams();
  const kioskId = params.get('kiosk');

  const now = useClock();
  const { loading, error, departments } = useKioskQueue(kioskId);
  const { mode: callMode } = useCallSoundMode(kioskId);
  const soundBlocked = useCallSoundBlocked();
  const { t: tr } = useLanguage();
  const { enabled: soundOn, enable: enableSound, latest } = useAnnouncer(departments, callMode);
  const { systemName, logo } = usePatientBranding();

  useEffect(() => {
    preloadCallSound();
  }, []);

  const [videoUrl, setVideoUrl] = useState(null);
  const [videoName, setVideoName] = useState(null);
  const [settings, setSettings] = useState(() => readSettings());
  const [videoError, setVideoError] = useState(null);

  // Shared video wins; otherwise fall back to the video saved in this browser.
  const shared = useSharedLobbyVideo(kioskId);
  const [showVideoPicker, setShowVideoPicker] = useState(false);
  const activeUrl = shared.url || videoUrl;
  const activeName = shared.url ? shared.name : videoName;
  const activeSettings = shared.url ? shared.settings : settings;
  const kioskName = useKioskName(kioskId, !activeUrl);

  /* load any video already saved for this kiosk */
  useEffect(() => {
    if (!kioskId) return undefined;
    let url = null;

    loadVideo(kioskId)
      .then((record) => {
        if (record?.blob) {
          url = URL.createObjectURL(record.blob);
          setVideoUrl(url);
          setVideoName(record.name);
        }
      })
      .catch(() => {});

    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [kioskId]);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      /* ignore */
    }
  }, [settings]);

  async function publish(file) {
    setVideoError(null);

    if (file.size > 500 * 1024 * 1024) {
      setVideoError('That file is larger than 500MB.');
      return;
    }

    try {
      await saveVideo(kioskId, { blob: file, name: file.name, size: file.size });
      setVideoUrl(URL.createObjectURL(file));
      setVideoName(file.name);
    } catch {
      setVideoError('Could not save the video on this device.');
    }
  }

  async function clearVideo() {
    await removeVideo(kioskId).catch(() => {});
    setVideoUrl(null);
    setVideoName(null);
  }

  const time = useMemo(
    () => now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    [now]
  );

  const date = useMemo(
    () => now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }),
    [now]
  );

  /* departments / video split, paging and the optional on-screen adjuster */
  const narrow = useNarrowScreen();
  const layout = useTvLayout(kioskId);
  const editMode = params.get('edit') === '1';

  const [dragValue, setDragValue] = useState(null);
  const bodyRef = useRef(null);
  const draggingRef = useRef(false);
  const dragValueRef = useRef(null);

  const videoWidth = editMode && dragValue != null ? dragValue : layout.value;
  const departmentsWidth = 100 - videoWidth;

  const { page, pageCount, fading } = useDepartmentPaging(departments.length);
  const pageStart = page * TV_PAGE_SIZE;
  const visibleDepartments = departments.slice(pageStart, pageStart + TV_PAGE_SIZE);
  const { columns, rows, spanLast } = gridFor(visibleDepartments.length || 1);
  const waitingRows = waitingRowsFor(visibleDepartments.length);
  const bigNumber = visibleDepartments.length <= 4;

  // Where the divider sits is read from the pointer against the body's
  // content box, so it stays correct whatever the screen size.
  const widthFromPointer = useCallback(
    (clientX) => {
      const el = bodyRef.current;
      if (!el) return videoWidth;

      const rect = el.getBoundingClientRect();
      const styles = window.getComputedStyle(el);
      const padLeft = parseFloat(styles.paddingLeft) || 0;
      const padRight = parseFloat(styles.paddingRight) || 0;
      const middle = 12; // the 0.75rem middle track
      const usable = rect.width - padLeft - padRight - middle;
      if (usable <= 0) return videoWidth;

      // The pointer sits on the centre of the middle track.
      const x = clientX - rect.left - padLeft - middle / 2;
      return clampVideoWidth(Math.round((1 - x / usable) * 100));
    },
    [videoWidth]
  );

  function beginDrag(event) {
    draggingRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const next = widthFromPointer(event.clientX);
    dragValueRef.current = next;
    setDragValue(next);
  }

  function moveDrag(event) {
    if (!draggingRef.current) return;
    const next = widthFromPointer(event.clientX);
    dragValueRef.current = next;
    setDragValue(next);
  }

  function endDrag() {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    // The override is saved once, on release, and wins on this screen only.
    if (dragValueRef.current != null) layout.saveOverride(dragValueRef.current);
    dragValueRef.current = null;
    setDragValue(null);
  }

  if (!kioskId) return <KioskPicker />;

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#F8F9FA]">

      {/* HEADER */}

      <header className="sticky top-0 z-30 flex shrink-0 items-center justify-between border-b border-[#E5E7EB] bg-white px-6 py-3">
        <div className="flex flex-col items-center gap-1">
          <Logo
            src={logo}
            fallbackSrc={logoTransparent}
            size="tv"
            alt={systemName}
            className="object-center"
          />
          <p className="text-sm font-semibold text-center text-[#4B5563]">
            {systemName}
          </p>
        </div>

        <div className="text-right">
          <p className="text-3xl font-bold text-[#1F2937]">{time}</p>
          <p className="text-sm font-medium text-[#4B5563]">{date}</p>
        </div>
      </header>

      {/* BODY */}

      <div
        ref={bodyRef}
        className="grid min-h-0 flex-1 p-3"
        style={{
          // Departments take the rest, the video takes videoWidth. A fixed
          // 0.75rem middle track holds the divider (edit mode) or the gap.
          gridTemplateColumns: narrow
            ? 'minmax(0, 1fr)'
            : `minmax(0, ${departmentsWidth}fr) 0.75rem minmax(0, ${videoWidth}fr)`,
          gridTemplateRows: narrow
            ? 'minmax(0, 1fr) 0.75rem minmax(0, 1fr)'
            : undefined,
          transition:
            dragValue != null ? 'none' : 'grid-template-columns 200ms ease',
        }}
      >

        {/* LEFT — departments */}

        <section className="flex min-h-0 min-w-0 flex-col">
          <div
            className="grid min-h-0 flex-1 gap-3 overflow-hidden transition-opacity duration-200"
            style={{
              opacity: fading ? 0 : 1,
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
            }}
          >
            {loading && departments.length === 0 && (
              <p style={{ gridColumn: '1 / -1' }} className="self-center text-center text-sm text-[#9CA3AF]">
                Loading departments...
              </p>
            )}

            {!loading && departments.length === 0 && !error && (
              <p style={{ gridColumn: '1 / -1' }} className="self-center text-center text-sm text-[#9CA3AF]">
                No departments assigned to this kiosk.
              </p>
            )}

            {error && (
              <p style={{ gridColumn: '1 / -1' }} className="self-center text-center text-sm text-[#9D0A0E]">
                {error}
              </p>
            )}

            {visibleDepartments.map((department, index) => (
              <DepartmentCard
                key={department.id}
                department={department}
                waitingRows={waitingRows}
                bigNumber={bigNumber}
                span={spanLast && index === visibleDepartments.length - 1}
              />
            ))}
          </div>

          {pageCount > 1 && (
            <p className="mt-2 shrink-0 text-center text-xs font-semibold uppercase tracking-wide text-[#9CA3AF]">
              {tr('tvPage.page', { current: page + 1, total: pageCount })}
            </p>
          )}
        </section>

        {/* adjuster — the middle track, only interactive in edit mode */}
        {narrow || !editMode ? (
          <div aria-hidden="true" />
        ) : (
          <div
            role="separator"
            aria-orientation="vertical"
            onPointerDown={beginDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            style={{ touchAction: 'none' }}
            className="relative z-10 flex cursor-col-resize items-center justify-center"
          >
            <span className="h-full w-0.5 rounded-full bg-[#E5E7EB]" />
            <span className="absolute h-10 w-1.5 rounded-full border border-[#E5E7EB] bg-white shadow-sm" />
          </div>
        )}

        {/* RIGHT — video */}

        <section className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-[#E5E7EB] bg-white">
          {activeUrl ? (
            <>
              <div className="relative min-h-0 flex-1 bg-black">
                <video
                  ref={attachVideo}
                  key={activeUrl}
                  src={activeUrl}
                  autoPlay
                  controls
                  loop={shared.url ? shared.nativeLoop : settings.loop}
                  onEnded={shared.url ? shared.onEnded : undefined}
                  muted={activeSettings.muted}
                  playsInline
                  className="absolute inset-0 h-full w-full object-cover"
                />
              </div>

              <div className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 overflow-hidden border-t border-[#E5E7EB] px-3 py-2 text-xs text-[#4B5563]">
                <span className="min-w-0 flex-1 truncate">{activeName}</span>
                <div className="flex shrink-0 items-center gap-2">
                  {activeSettings.muted && (
                    <span className="rounded bg-[#F1F3F5] px-2 py-0.5">Muted for Lobby</span>
                  )}
                  {shared.url && shared.videos.length > 1 && (
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setShowVideoPicker((open) => !open)}
                        aria-expanded={showVideoPicker}
                        className="swu-press rounded-md border border-[#E5E7EB] px-2 py-1 font-medium transition-colors hover:border-[#F0DADA] hover:text-[#9D0A0E]"
                      >
                        Videos
                      </button>
                      {showVideoPicker && (
                        <div className="absolute bottom-full right-0 z-20 mb-2 w-64 rounded-lg border border-[#E5E7EB] bg-white p-1 shadow-lg">
                          <button
                            type="button"
                            onClick={() => {
                              shared.chooseVideo(null);
                              setShowVideoPicker(false);
                            }}
                            className={`block w-full rounded-md px-2 py-1.5 text-left font-semibold hover:bg-[#F1F3F5] ${shared.overrideId ? '' : 'text-[#9D0A0E]'}`}
                          >
                            Follow admin choice
                          </button>
                          {shared.videos.map((video) => (
                            <button
                              key={video.id}
                              type="button"
                              onClick={() => {
                                shared.chooseVideo(video.id);
                                setShowVideoPicker(false);
                              }}
                              className={`block w-full truncate rounded-md px-2 py-1.5 text-left hover:bg-[#F1F3F5] ${shared.overrideId === video.id ? 'font-bold text-[#9D0A0E]' : ''}`}
                            >
                              {video.name}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {SHOW_TV_UPLOAD_PANEL && !shared.url && (
                  <button
                    type="button"
                    onClick={clearVideo}
                    className="swu-press rounded-md border border-[#E5E7EB] px-2 py-1 font-medium transition-colors hover:border-[#F0DADA] hover:text-[#9D0A0E]"
                  >
                    Replace video
                  </button>
                  )}
                </div>
              </div>

              {/* announcement */}
              {latest && (
                <div
                  key={latest.key}
                  className="swu-enter flex min-w-0 shrink-0 items-center gap-3 overflow-hidden bg-[#9D0A0E] px-4 py-3 text-white"
                >
                  <Megaphone size={18} className="shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-bold uppercase tracking-wide text-white/80">
                      {latest.recall ? 'Repeat Call' : 'Patient Announcement'}
                    </p>
                    <p className="truncate text-sm">
                      {latest.recall ? 'Paging again' : 'Paging'}{' '}
                      <span className="font-bold">{latest.number}</span>
                      {latest.terminal ? ` to Terminal ${latest.terminal}` : ''} &middot; Please
                      present your appointment slip or valid government ID.
                    </p>
                  </div>
                </div>
              )}
            </>
          ) : SHOW_TV_UPLOAD_PANEL ? (
            <UploadPanel
              onPublish={publish}
              settings={settings}
              setSettings={setSettings}
              error={videoError}
            />
          ) : (
            <NoLobbyVideoGuide
              kioskLabel={kioskName || String(kioskId).slice(0, 8)}
              failed={Boolean(shared.readError)}
              tr={tr}
            />
          )}
        </section>
      </div>

      {/* on-screen adjuster controls — edit mode only, never on the public screen */}
      {editMode && (
        <button
          type="button"
          onClick={layout.clearOverride}
          className="swu-press fixed bottom-4 right-4 z-40 rounded-lg border border-[#E5E7EB] bg-white px-3 py-2 text-xs font-semibold text-[#4B5563] shadow-sm transition-colors hover:border-[#F0DADA] hover:text-[#9D0A0E]"
        >
          {tr('tvPage.resetLayout')}
        </button>
      )}

      {(!soundOn || soundBlocked) && callMode !== 'muted' && (
        <div className="swu-enter-fade fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 px-6">
          <div className="swu-pop w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-2xl">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#FBF1F1] text-[#9D0A0E]">
              <Volume2 size={26} />
            </span>

            <h2 className="mt-4 text-xl font-bold text-[#1F2937]">
              {tr('callSound.tv.turnOn')}
            </h2>

            <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-[#4B5563]">
              {tr('callSound.tv.body')}
            </p>

            <button
              type="button"
              onClick={enableSound}
              className="swu-press mt-6 w-full rounded-lg bg-[#9D0A0E] py-3 text-base font-bold text-white transition-colors hover:bg-[#7D080B]"
            >
              {tr('callSound.tv.start')}
            </button>

            <p className="mt-3 text-xs text-[#9CA3AF]">
              {tr('callSound.tv.foot')}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
