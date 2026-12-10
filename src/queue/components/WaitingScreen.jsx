import React, { useEffect, useState } from 'react'
import {
  Megaphone,
  Users,
  Clock,
  BellRing,
  RefreshCw,
} from 'lucide-react'
import TrackerShell from './TrackerShell.jsx'
import { formatWait, readWaitSeconds } from '../utils/formatWait'

// Same floor as the backend: a waiting ticket never shows less than this.
const MIN_WAIT_SECONDS = 30

export default function WaitingScreen({ ticket }) {
  /*
   * ============================================================
   * ESTIMATED WAIT COUNTDOWN
   * ============================================================
   *
   * The server's estimate (estimatedWaitSeconds) is live, so each poll
   * simply replaces it. Between polls the display counts down once a
   * second from the moment that poll arrived (ticket.receivedAt), then
   * the next poll corrects it.
   */

  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const serverSeconds =
    readWaitSeconds(
      ticket.estimatedWaitSeconds,
      ticket.estimatedWaitMinutes
    ) ?? MIN_WAIT_SECONDS

  const elapsedSeconds = ticket.receivedAt
    ? Math.max(0, Math.floor((now - ticket.receivedAt) / 1000))
    : 0

  // While still waiting, never show less than the server's 30-second floor.
  const remainingSeconds = Math.max(
    MIN_WAIT_SECONDS,
    serverSeconds - elapsedSeconds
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

  const activeStatus = String(ticket.status || '').toLowerCase()

  const estimatedWaitText =
    activeStatus === 'called' || activeStatus === 'serving'
      ? "It's your turn"
      : formatWait(remainingSeconds)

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

          <p className="mt-1 text-xl font-bold whitespace-nowrap text-[#1F2937]">
            {estimatedWaitText}
          </p>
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