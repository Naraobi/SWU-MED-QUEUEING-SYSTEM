import React, { useEffect, useState } from 'react'
import {
  Megaphone,
  Users,
  Clock,
  BellRing,
  RefreshCw,
} from 'lucide-react'
import TrackerShell from './TrackerShell.jsx'
import {
  SERVER_MIN_WAIT_SECONDS,
  formatCountdown,
  nextCallTarget,
  readWaitSeconds,
} from '../utils/formatWait'

function readStoredTarget(key) {
  try {
    const stored = key ? JSON.parse(localStorage.getItem(key) || 'null') : null
    return stored && Number.isFinite(stored.time) ? stored : null
  } catch {
    return null
  }
}

export default function WaitingScreen({ ticket }) {
  /*
   * ============================================================
   * ESTIMATED WAIT COUNTDOWN
   * ============================================================
   *
   * The client keeps an "estimated call time" and counts down to it every
   * second. A poll only moves it when something real changed (see
   * nextCallTarget), so the countdown does not jump back up every 5 s.
   * Kept in localStorage per ticket so reloading the page continues it.
   */

  const ticketId = ticket.queueId || ticket.queue_id || null
  const storageKey = ticketId ? `swumed_tracker_call_target_${ticketId}` : null

  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const [target, setTarget] = useState(() => readStoredTarget(storageKey))

  const activeStatus = String(ticket.status || '').toLowerCase()

  const poll = {
    serverSeconds:
      readWaitSeconds(
        ticket.estimatedWaitSeconds,
        ticket.estimatedWaitMinutes
      ) ?? SERVER_MIN_WAIT_SECONDS,
    // waitingAhead drops as soon as someone ahead is called; peopleAhead
    // only when they finish. Either is a real change.
    ahead: `${ticket.waitingAhead ?? ''}/${ticket.peopleAhead ?? ''}`,
    status: activeStatus,
    receivedAt: ticket.receivedAt ?? now,
  }

  // Adjusting state from new props during render (React's documented pattern);
  // only updates when the target really moves, so it settles in one pass.
  const nextTarget = nextCallTarget(target, poll)
  if (nextTarget !== target) {
    setTarget(nextTarget)
  }

  useEffect(() => {
    if (!storageKey || !target) return
    try {
      localStorage.setItem(storageKey, JSON.stringify(target))
    } catch {
      // Private mode: the countdown still works, it just restarts on reload.
    }
  }, [storageKey, target])

  const remainingSeconds = Math.max(
    0,
    Math.ceil(((nextTarget?.time ?? now) - now) / 1000)
  )

  /*
   * ============================================================
   * QUEUE PROGRESS
   * ============================================================
   */

  const total = Math.max(
    Number(ticket.totalAheadAtIssue) || 0,
    Number(ticket.peopleAhead) || 0
  )

  const peopleAhead =
    Number(ticket.peopleAhead) || 0

  let progressPct = 0

  if (
    ticket.status === 'called' ||
    ticket.status === 'serving'
  ) {
    progressPct = 100
  } else if (ticket.status === 'completed') {
    progressPct = 100
  } else if (total > 0) {
    const servedSoFar = Math.max(
      total - peopleAhead,
      0
    )

    progressPct = Math.min(
      100,
      Math.round(
        (servedSoFar / total) * 100
      )
    )
  }

  /*
   * ============================================================
   * PRIORITY TICKET STYLING
   * ============================================================
   */

  const isPriority = String(
    ticket.queueNumber || ''
  )
    .toUpperCase()
    .startsWith('P-')

  const numberColor = isPriority
    ? 'text-[#9D0A0E]'
    : 'text-[#1F2937]'

  /*
   * ============================================================
   * FORMAT WAIT TIME
   * ============================================================
   */

  // The "4:32" timer only while waiting and counting; otherwise a text message.
  const showTimer =
    activeStatus !== 'called' &&
    activeStatus !== 'serving' &&
    remainingSeconds > 0

  const estimatedWaitText =
    activeStatus === 'called' || activeStatus === 'serving'
      ? "It's your turn"
      : remainingSeconds > 0
        ? formatCountdown(remainingSeconds)
        : 'Any moment now'

  return (
    <TrackerShell
      title={`${ticket.department} Waiting Area`}
      subtitle="Please wait for your number to be called on the screen."
      footer={
        <>
          <span className="inline-flex items-center gap-1.5">
            <RefreshCw size={12} />
            Data auto-updates every 5 seconds
          </span>

          <br />

          Please do not close this window or lock your screen.
        </>
      }
    >
      {/* TICKET NUMBER */}

      <div className="overflow-hidden rounded-xl border border-[#E5E7EB] shadow-sm">
        <div className="h-1.5 w-full bg-[#9D0A0E]" />

        <div className="px-5 py-4 text-center">
          <p className="text-xs font-bold uppercase tracking-wide text-[#9D0A0E]">
            Your Ticket Number
          </p>

          <p
            className={`mt-1 text-4xl font-extrabold sm:text-5xl ${numberColor}`}
          >
            {ticket.queueNumber}
          </p>

          <span className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[#EBF3FE] px-3 py-1 text-xs font-medium text-[#1D4ED8]">
            <BellRing size={12} />

            We will notify you when it&rsquo;s time.
          </span>
        </div>
      </div>

      {/* NOW SERVING */}

      <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-[#F1F5F9] px-4 py-3">
        <p className="flex items-center gap-2 text-sm font-semibold text-[#1F2937]">
          <Megaphone
            size={16}
            className="text-[#1D4ED8]"
          />

          Now Serving
        </p>

        <span className="rounded-lg border border-[#E5E7EB] bg-white px-4 py-1.5 text-sm font-bold text-[#1F2937]">
          {ticket.nowServing}
        </span>
      </div>

      {/* PEOPLE AHEAD + ESTIMATED WAIT */}

      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="rounded-xl border border-[#E5E7EB] px-4 py-3 text-center">
          <Users
            size={16}
            className="mx-auto text-[#6B7280]"
          />

          <p className="mt-1.5 text-xs font-semibold uppercase tracking-wide text-[#6B7280]">
            People Ahead
          </p>

          <p className="mt-1 text-2xl font-bold text-[#1F2937]">
            {ticket.peopleAhead}
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E7EB] px-4 py-3 text-center">
          <Clock
            size={16}
            className="mx-auto text-[#6B7280]"
          />

          <p className="mt-1.5 text-xs font-semibold uppercase tracking-wide text-[#6B7280]">
            Estimated Wait
          </p>

          {/*
            Fixed height = timer line + its small label, so switching to a
            text message ("Any moment now", "It's your turn") never changes
            the box height.
          */}
          <div className="mt-1 flex h-[2.875rem] flex-col items-center justify-center">
            {showTimer ? (
              <>
                {/* role="timer" is not announced every second by screen readers. */}
                <p
                  role="timer"
                  aria-label={`Estimated wait ${estimatedWaitText}`}
                  className="text-xl font-bold tabular-nums whitespace-nowrap text-[#1F2937]"
                >
                  {estimatedWaitText}
                </p>

                {activeStatus === 'waiting' && (
                  <p className="mt-0.5 text-[10px] leading-[15px] text-[#9CA3AF]">
                    min : sec, estimated
                  </p>
                )}
              </>
            ) : (
              // Smaller, fluid size; wraps to two centred lines on narrow phones.
              <p className="max-w-full text-[clamp(0.8rem,3.6vw,1.05rem)] font-bold leading-tight text-balance break-words text-[#1F2937]">
                {estimatedWaitText}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* PROGRESS */}

      <div className="mt-4 rounded-xl border border-[#E5E7EB] px-4 py-4">
        <p className="text-sm font-bold text-[#1F2937]">
          Your Queue Progress
        </p>

        <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-[#DBEAFE]">
          <div
            className="h-full rounded-full bg-[#1E3A8A] transition-all duration-700"
            style={{
              width: `${progressPct}%`,
            }}
          />
        </div>

        <div className="mt-2 flex items-start justify-between gap-3 text-xs">
          <p className="text-[#6B7280]">
            Now Serving
            <br />

            <span className="font-semibold text-[#1F2937]">
              {ticket.nowServing}
            </span>
          </p>

          <p className="text-right text-[#6B7280]">
            Your Number
            <br />

            <span
              className={`font-semibold ${numberColor}`}
            >
              {ticket.queueNumber}
            </span>
          </p>
        </div>
      </div>
    </TrackerShell>
  )
}