import {
  useEffect,
  useRef,
  useState,
} from 'react'

import { BellRing } from 'lucide-react'

import * as api from '../../services/api'

import WaitingScreen from '../../components/WaitingScreen.jsx'

import YourTurnScreen from '../../components/YourTurnScreen.jsx'

import CompletedScreen from '../../components/CompletedScreen.jsx'

import Logo from '../../components/Logo';
import defaultLogo from '../../../assets/logo.png';
import { usePatientBranding } from '../../services/patientBranding';
import {
  TURN_VIBRATION_PATTERN,
  canNotify,
  canVibrate,
  playTurnSound,
  readAlertsChoice,
  registerAlertWorker,
  requestNotificationPermission,
  saveAlertsChoice,
  showTurnNotification,
  unlockSound,
  vibrate,
} from '../../services/turnAlerts';

const POLL_INTERVAL_MS = 5000

/*
 * PREVIEW MODE — for checking the screens without a live ticket.
 *
 *   /tracker?preview=waiting
 *   /tracker?preview=turn
 *   /tracker?preview=completed
 *
 * Add &type=regular to see a regular (non-priority) ticket.
 *
 * Sample data only; never touches the API.
 */
const PREVIEW_STATUS = {
  waiting: 'waiting',
  turn: 'serving',
  completed: 'completed',
}

function buildPreviewTicket(mode, regular, receivedAt) {
  return {
    // Fixed per page load so the preview countdown runs like a real poll.
    receivedAt,

    status: PREVIEW_STATUS[mode],

    queueNumber:
      regular
        ? 'BP-022'
        : 'P-BP-021',

    isPriority:
      !regular,

    department:
      'Billing / Payment',

    terminal:
      'Terminal 2',

    nowServing:
      'BP-016',

    peopleAhead:
      5,

    estimatedWaitMinutes:
      36,

    estimatedWaitSeconds:
      36 * 60 + 20,

    totalAheadAtIssue:
      10,
  }
}


export default function TrackerPage() {
  const branding = usePatientBranding();
  const notificationIcon = branding.logo || defaultLogo;

  /* ==========================================================================
     URL PARAMETERS
  ========================================================================== */

  const params =
    new URLSearchParams(
      window.location.search
    )

  const ticketId =
    params.get('ticket')

  const previewMode =
    PREVIEW_STATUS[
      params.get('preview')
    ]
      ? params.get('preview')
      : null

  const [pageLoadedAt] = useState(() => Date.now())

  const previewTicket =
    previewMode
      ? buildPreviewTicket(
          previewMode,
          params.get('type') === 'regular',
          pageLoadedAt
        )
      : null

  /* ==========================================================================
     ALERT SETUP STATE
  ========================================================================== */

  /*
   * 'enabled' | 'dismissed' | null (not asked yet), kept in localStorage
   * so the "Tap to enable alerts" button only shows once per device.
   */
  const [
    alertsChoice,
    setAlertsChoice,
  ] = useState(readAlertsChoice)

  /*
   * Chrome only allows vibration (and mobile browsers only allow sound)
   * after the patient has tapped THIS page load. Saved permissions do not
   * carry over a reload, so track whether a tap has happened yet.
   */
  const [
    pageTapped,
    setPageTapped,
  ] = useState(
    () => Boolean(navigator.userActivation?.hasBeenActive)
  )

  // Full-screen colour flash when called (the main cue on iPhone, which cannot vibrate).
  const [
    flashing,
    setFlashing,
  ] = useState(false)

  const vibrationSupported = canVibrate()

  /* ==========================================================================
     TICKET STATE
  ========================================================================== */

  const [
    ticket,
    setTicket,
  ] = useState(null)

  const [
    error,
    setError,
  ] = useState(null)

  /* ==========================================================================
     TURN NOTIFICATION STATE
  ========================================================================== */

  /*
   * Controls the temporary on-screen
   * notification.
   */
  const [
    turnNotification,
    setTurnNotification,
  ] = useState(false)

  /*
   * Stores the previous queue status.
   *
   * Used to detect:
   *
   * waiting → called
   * waiting → serving
   */
  const previousStatusRef =
    useRef(null)

  /*
   * Stores the previous call/recall marker.
   *
   * Used to detect:
   *
   * notificationVersion 1 → 2
   * notificationVersion 2 → 3
   */
  const previousCallMarkerRef =
    useRef(null)

  /*
   * Prevents the first API response from
   * immediately triggering a notification.
   */
  const initializedRef =
    useRef(false)

  /*
   * Stores the temporary notification timeout.
   */
  const notificationTimeoutRef =
    useRef(null)

  /* ==========================================================================
     FIRST TAP ON THIS PAGE LOAD
  ========================================================================== */

  /*
   * Any tap on the page re-arms vibration and unlocks the sound for this
   * page load, so a patient who enabled alerts on an earlier visit only
   * needs to touch the page once.
   */
  useEffect(() => {

    if (pageTapped) {
      return
    }

    const onFirstTap = () => {
      unlockSound()
      setPageTapped(true)
    }

    window.addEventListener('pointerdown', onFirstTap, { once: true })
    window.addEventListener('keydown', onFirstTap, { once: true })

    return () => {
      window.removeEventListener('pointerdown', onFirstTap)
      window.removeEventListener('keydown', onFirstTap)
    }

  }, [
    pageTapped,
  ])

  // The notification worker must be registered on every visit, not only the first.
  useEffect(() => {
    if (alertsChoice === 'enabled' && !previewMode) {
      registerAlertWorker()
    }
  }, [
    alertsChoice,
    previewMode,
  ])

  /* ==========================================================================
     ENABLE ALERTS (one tap)
  ========================================================================== */

  const enableAlerts =
    async () => {

      // These must run synchronously inside the tap to be allowed.
      vibrate(50)
      unlockSound()
      setPageTapped(true)

      saveAlertsChoice('enabled')
      setAlertsChoice('enabled')

      await requestNotificationPermission()
      await registerAlertWorker()

    }

  const dismissAlerts =
    () => {

      saveAlertsChoice('dismissed')
      setAlertsChoice('dismissed')

    }

  /* ==========================================================================
     TURN NOTIFICATION HELPER
  ========================================================================== */

  /*
   * Shows the notification and performs:
   *
   * 1. On-screen notification
   * 2. Notification sound
   * 3. Vibration request
   * 4. Browser notification
   *
   * This helper is used for BOTH:
   *
   * 1. waiting → called/serving
   * 2. Recall
   */
  const triggerTurnNotification =
    (currentTicket) => {

      /*
       * On-screen toast + full-screen flash.
       */
      setTurnNotification(
        true
      )

      setFlashing(
        true
      )

      /*
       * Sound and vibration. Both are silently ignored by the browser
       * if the page has not been tapped during this page load.
       */
      playTurnSound()

      vibrate(
        TURN_VIBRATION_PATTERN
      )

      /*
       * System notification when the tab is in the background. It carries
       * its own vibration, which works even though navigator.vibrate()
       * does not in a hidden tab.
       */
      if (
        document.visibilityState !== 'visible'
      ) {

        showTurnNotification(
          "It's your turn!",
          {
            body:
              `${currentTicket?.queueNumber || 'Your number'}: please proceed to ${
                currentTicket?.terminal ||
                'your assigned terminal'
              }.`,

            icon: notificationIcon,
          }
        )

      }

      /*
       * Clear an existing notification timeout.
       */
      if (
        notificationTimeoutRef.current
      ) {

        clearTimeout(
          notificationTimeoutRef.current
        )

      }

      /*
       * Keep the on-screen notification
       * visible for 6 seconds.
       */
      notificationTimeoutRef.current =
        setTimeout(() => {

          setTurnNotification(
            false
          )

          setFlashing(
            false
          )

        }, 6000)

    }

  /* ==========================================================================
     CLEANUP
  ========================================================================== */

  /*
   * Clean up the notification timeout
   * when the component is unmounted.
   */
  useEffect(() => {

    return () => {

      if (
        notificationTimeoutRef.current
      ) {

        clearTimeout(
          notificationTimeoutRef.current
        )

      }

    }

  }, [])

  /* ==========================================================================
     POLL TICKET STATUS
  ========================================================================== */

  useEffect(() => {

    let cancelled = false

    const load = async () => {

      /*
       * Preview mode does not contact
       * the API.
       */
      if (previewMode) {
        return
      }

      /*
       * No ticket ID in the QR URL.
       */
      if (!ticketId) {

        setError(
          'No ticket number was provided.'
        )

        return

      }

      try {

        const result =
          await api.fetchTicketStatus(
            ticketId
          )

        if (cancelled) {
          return
        }

        /*
         * API returned an error.
         */
        if (result.error) {

          setError(
            result.error
          )

          setTicket(null)

          return

        }

        /* ====================================================================
           CURRENT STATUS
        ==================================================================== */

        const currentStatus =
          result.status

        /*
         * Determine whether the ticket
         * is currently called or being served.
         */
        const isNowCalled =
          currentStatus === 'called' ||
          currentStatus === 'serving'

        /*
         * Determine whether the previous
         * state was waiting.
         */
        const wasWaiting =
          previousStatusRef.current === 'waiting'

        /* ====================================================================
           CALL / RECALL MARKER
        ==================================================================== */

        /*
         * The backend can return one of these
         * supported values.
         *
         * Preferred:
         *
         *   notificationVersion
         *
         * Other supported names:
         *
         *   notification_version
         *   callSequence
         *   call_sequence
         *   recallCount
         *   recall_count
         *
         * Example:
         *
         *   1 = first call
         *   2 = first recall
         *   3 = second recall
         */
        const currentCallMarker =
          result.notificationVersion ??
          result.notification_version ??
          result.callSequence ??
          result.call_sequence ??
          result.recallCount ??
          result.recall_count ??
          null

        /*
         * Detect whether the backend marker
         * changed since the previous poll.
         *
         * This allows Recall to trigger
         * another notification.
         */
        const callMarkerChanged =
          initializedRef.current &&
          currentCallMarker !== null &&
          previousCallMarkerRef.current !== null &&
          String(
            currentCallMarker
          ) !==
            String(
              previousCallMarkerRef.current
            )

        /* ====================================================================
           DETERMINE WHETHER TO NOTIFY
        ==================================================================== */

        /*
         * NORMAL CALL
         *
         * waiting → called
         * waiting → serving
         */
        const normalCallDetected =
          initializedRef.current &&
          wasWaiting &&
          isNowCalled

        /*
         * RECALL
         *
         * The status may remain:
         *
         * serving → serving
         *
         * while the notification marker changes:
         *
         * 1 → 2
         */
        const recallDetected =
          initializedRef.current &&
          isNowCalled &&
          callMarkerChanged

        /*
         * Trigger the notification if either
         * a normal call OR a recall happened.
         */
        if (
          normalCallDetected ||
          recallDetected
        ) {

          triggerTurnNotification(
            result
          )

        }

        /* ====================================================================
           SAVE CURRENT VALUES FOR NEXT POLL
        ==================================================================== */

        /*
         * Save the current status.
         */
        previousStatusRef.current =
          currentStatus

        /*
         * Save the current call/recall marker.
         */
        previousCallMarkerRef.current =
          currentCallMarker

        /*
         * The first successful response
         * establishes the initial state.
         *
         * Therefore, if the Tracker is opened
         * while the patient is already serving,
         * it will NOT immediately make a sound
         * or notification.
         */
        initializedRef.current =
          true

        setError(null)

        // receivedAt lets the waiting screen count down from this poll's estimate.
        setTicket({
          ...result,
          receivedAt: Date.now(),
        })

      } catch (err) {

        if (!cancelled) {

          setError(
            err.message ||
              'Failed to retrieve ticket information.'
          )

          setTicket(null)

        }

      }

    }

    /*
     * Load immediately.
     */
    load()

    /*
     * Continue checking every 5 seconds.
     */
    const interval =
      setInterval(
        load,
        POLL_INTERVAL_MS
      )

    /*
     * Background tabs are throttled (Chrome can slow the timer to once a
     * minute), so check right away when the patient comes back.
     */
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        load()
      }
    }

    document.addEventListener(
      'visibilitychange',
      onVisible
    )

    return () => {

      cancelled = true

      clearInterval(
        interval
      )

      document.removeEventListener(
        'visibilitychange',
        onVisible
      )

    }

  }, [
    ticketId,
    previewMode,
  ])

  /* ==========================================================================
     DISPLAYED TICKET
  ========================================================================== */

  /*
   * Use the preview ticket when preview mode
   * is active.
   *
   * Otherwise use the live API ticket.
   */
  const shown =
    previewTicket || ticket

  /* ==========================================================================
     TICKET NOT FOUND / API ERROR
  ========================================================================== */

  if (
    !previewTicket &&
    error
  ) {

    return (

      <div className="flex min-h-screen items-center justify-center bg-[#EAF3FB] px-4">

        <div className="w-full max-w-md rounded-2xl bg-white p-8 text-center shadow-lg">

          <Logo
            src={branding.logo}
            size="lg"
            alt={branding.systemName}
            className="mx-auto"
          />

          <h1 className="mt-5 text-xl font-bold text-[#1F2937]">
            Ticket Not Found
          </h1>

          <p className="mt-2 text-sm leading-6 text-[#4B5563]">
            {error}
          </p>

          <p className="mt-5 text-xs text-[#9CA3AF]">
            Please scan the QR code on your ticket
            again, or ask the front desk for help.
          </p>

        </div>

      </div>

    )

  }

  /* ==========================================================================
     LOADING SCREEN
  ========================================================================== */

  if (!shown) {

    return (

      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#EAF3FB]">

        <span
          aria-hidden="true"
          className="h-8 w-8 animate-spin rounded-full border-4 border-[#F0DADA] border-t-[#9D0A0E]"
        />

        <p className="text-sm text-[#4B5563]">
          Loading your ticket...
        </p>

      </div>

    )

  }

  /* ==========================================================================
     MAIN TRACKER
  ========================================================================== */

  return (

    <div
      className={`relative min-h-screen ${
        !previewMode && alertsChoice === null ? 'pb-48' : ''
      }`}
    >

      {/* ======================================================================
         "TAP TO ENABLE ALERTS" (once per device) / RE-ARM HINT
      ========================================================================== */}

      {!previewMode && alertsChoice === null && (

        <div className="fixed inset-x-0 bottom-0 z-[90] px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">

          <div className="mx-auto w-full max-w-md rounded-2xl border border-[#E5E7EB] bg-white p-4 shadow-2xl">

            <button
              type="button"
              onClick={enableAlerts}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#9D0A0E] px-4 py-3.5 text-base font-bold text-white shadow-sm transition hover:bg-[#82080B] active:scale-[0.99]"
            >
              <BellRing
                size={18}
                aria-hidden="true"
              />
              Tap to enable alerts
            </button>

            <p className="mt-2 text-center text-xs leading-5 text-[#6B7280]">
              {vibrationSupported
                ? "We'll vibrate your phone, play a sound"
                : "We'll play a sound, flash the screen"}
              {canNotify() ? ' and send a notification' : ''} when
              it&rsquo;s your turn.
            </p>

            <button
              type="button"
              onClick={dismissAlerts}
              className="mt-1 w-full rounded-lg py-1.5 text-xs font-medium text-[#6B7280] hover:text-[#1F2937]"
            >
              Not now
            </button>

          </div>

        </div>

      )}

      {!previewMode && alertsChoice === 'enabled' && !pageTapped && (

        <button
          type="button"
          onClick={() => setPageTapped(true)}
          className="fixed inset-x-0 bottom-4 z-[90] mx-auto flex w-max max-w-[calc(100%-2rem)] items-center gap-2 rounded-full bg-[#1F2937] px-4 py-2.5 text-xs font-semibold text-white shadow-lg"
        >
          <BellRing
            size={14}
            aria-hidden="true"
          />
          Tap here to turn your alerts on
        </button>

      )}

      {/* ======================================================================
         FULL-SCREEN FLASH WHEN CALLED
      ========================================================================== */}

      {flashing && (

        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[80] bg-[#9D0A0E]/40 motion-safe:animate-pulse"
        />

      )}

      {/* ======================================================================
         TURN NOTIFICATION TOAST
      ========================================================================== */}

      {turnNotification && (

        <div
          role="alert"
          className="fixed left-1/2 top-4 z-[100] w-[calc(100%-2rem)] max-w-md -translate-x-1/2"
        >

          <div className="flex items-center gap-3 rounded-xl border border-[#E5E7EB] bg-white px-4 py-3 shadow-lg">

            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#9D0A0E]">

              <BellRing
                size={17}
                className="text-white"
              />

            </div>

            <div className="min-w-0">

              <p className="text-sm font-bold text-[#1F2937]">
                It&rsquo;s your turn!
              </p>

              <p className="mt-0.5 text-xs text-[#6B7280]">

                Please proceed to{' '}

                <span className="font-semibold text-[#1F2937]">
                  {
                    shown?.terminal ||
                    'your assigned terminal'
                  }
                </span>

                .

              </p>

            </div>

          </div>

        </div>

      )}

      {/* ======================================================================
         EXISTING SCREEN SWITCHING

         completed → CompletedScreen

         called/serving → YourTurnScreen

         everything else → WaitingScreen
      ========================================================================== */}

      <div className="transition-opacity duration-200 ease-out">

        {shown.status === 'completed' ? (

          <CompletedScreen
            ticket={shown}
          />

        ) : shown.status === 'called' ||
          shown.status === 'serving' ? (

          <YourTurnScreen
            ticket={shown}
          />

        ) : (

          <WaitingScreen
            ticket={shown}
          />

        )}

      </div>

    </div>

  )

}
