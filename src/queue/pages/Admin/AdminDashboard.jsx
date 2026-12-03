import { useEffect, useMemo, useRef, useState } from 'react';
import { auth } from "../../../firebase";

import {
  Bell,
  CheckCircle2,
  Clock3,
  Gauge,
  IdCard,
  Info,
  Monitor,
  MoreHorizontal,
  RefreshCw,
  Sparkles,
  TriangleAlert,
  Undo2,
  Users,
} from 'lucide-react';

import {
  getUsers,
  getTerminals,
  getDashboardAnalytics,
  getSecurityPinStatus,
  setupSecurityPin,
} from "../../services/backendApi";
import { useAuth } from '../../services/Authcontext';
import { useQueue } from '../../context/QueueContext';

import DashboardFilter from './DashboardFilter';
import {
  SettingsExactCreatePinModal,
  SettingsExactPinSuccessModal,
} from './AdminScreens';

import { THEME } from './adminHelpers';
import {
  formatFilterLabel,
  keyToDate,
  makeDefaultFilter,
  manilaTodayKey,
  resolveDashboardRange,
} from './manilaDate';

import { formatLongDate } from './i18n';
import { useLanguage } from './LanguageContext';

// =====================================================
// FALLBACK
// =====================================================
//
// Every queue_number in queue_ticket is prefixed with
// a department code such as:
//
// BP = Billing/Payment
// LB = Laboratory
//
// If the logged-in user's department prefix is not yet
// available, BP is temporarily used.
//
const FALLBACK_DEPARTMENT_PREFIX = 'BP';

// =====================================================
// HELPERS
// =====================================================

function normalizeRole(role) {
  if (!role) return '';

  if (typeof role === 'string') {
    return role.trim().toLowerCase();
  }

  return String(
    role.role ||
      role.name ||
      ''
  )
    .trim()
    .toLowerCase();
}

function normalizeId(value) {
  if (value === null || value === undefined) {
    return null;
  }

  return String(value);
}

function normalizeDepartmentId(user) {
  return normalizeId(
    user?.department_id ??
      user?.departmentId ??
      user?.department?.department_id ??
      user?.department?.id
  );
}

function normalizeStatus(status) {
  return String(status || '')
    .trim()
    .toLowerCase();
}

// =====================================================
// AI-ASSISTED INSIGHTS
// =====================================================
//
// Lightweight, rule-based insights derived from the
// data already loaded on this dashboard (no extra
// fetches / no invented numbers).
//
function buildInsights({
  waiting,
  skipped,
  completed,
  staffLabel,
  t,
}) {
  const insights = [];

  const totalHandled =
    Number(completed || 0) +
    Number(skipped || 0);

  const skipRate =
    totalHandled > 0
      ? Math.round(
          (Number(skipped || 0) /
            totalHandled) *
            100
        )
      : 0;

  if (Number(waiting || 0) >= 10) {
    insights.push({
      icon: Info,
      message: t('insights.highWaiting', { waiting }),
    });
  }

  const [activeStr, totalStr] =
    String(staffLabel || '').split('/');

  const activeNum = Number(activeStr);
  const totalNum = Number(totalStr);

  if (
    totalNum > 0 &&
    activeNum / totalNum < 0.5
  ) {
    insights.push({
      icon: Gauge,
      message: t('insights.lowStaffActive', { active: activeStr, total: totalStr }),
    });
  }

  if (skipRate >= 15) {
    insights.push({
      icon: TriangleAlert,
      message: t('insights.highSkipRate', { rate: skipRate }),
    });
  }

  if (insights.length === 0) {
    insights.push({
      icon: Info,
      message: t('insights.allNormalDashboard'),
    });
  }

  return insights;
}

// =====================================================
// DONUT CHART
// =====================================================

function DonutChart({ slices }) {
  const radius = 39;
  const circumference = 2 * Math.PI * radius;

  const total = slices.reduce(
    (sum, slice) => sum + slice.value,
    0
  );

  // Each slice starts where the previous one ended.
  const arcs = slices.map((slice, index) => ({
    slice,
    length: (slice.value / (total || 1)) * circumference,
    offset:
      slices
        .slice(0, index)
        .reduce((sum, previous) => sum + previous.value, 0) /
      (total || 1) *
      circumference,
  }));

  if (total === 0) {
    return (
      <svg
        viewBox="0 0 100 100"
        className="h-32 w-32"
        aria-label="Queue status distribution"
      >
        <circle
          cx="50"
          cy="50"
          r={radius}
          fill="none"
          style={{ stroke: 'var(--admin-border, ' + THEME.border + ')' }}
          strokeWidth="13"
        />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 100 100"
      className="h-32 w-32 -rotate-90"
      aria-label="Queue status distribution"
    >
      {arcs.map(({ slice, length, offset }) => (
        <circle
          key={slice.label}
          cx="50"
          cy="50"
          r={radius}
          fill="none"
          style={{ stroke: slice.color }}
          strokeWidth="13"
          strokeDasharray={`${length} ${
            circumference - length
          }`}
          strokeDashoffset={-offset}
        />
      ))}
    </svg>
  );
}

// =====================================================
// ADMIN DASHBOARD
// =====================================================


// Dashboard metric card — mirrors the exact Queue Management typography,
// spacing, borders, and sizing without changing the shared StatCard.
function DashboardStatCard({ label, value, caption, icon: Icon, highlight = false }) {
  return (
    <div className={`flex h-[152px] flex-col justify-between rounded-xl border bg-white p-[25px] transition-all duration-200 hover:-translate-y-1 hover:border-[#9D0A0E]/40 hover:shadow-lg ${highlight ? 'border-[#E6E6E6]' : 'border-[#C3C6D7]'}`}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-[0.6px] text-[#1F2937]">{label}</p>
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#F7EEEE] text-[#9D0A0E]">
          <Icon size={18} />
        </span>
      </div>
      <p className="text-[30px] font-bold leading-[38px] tracking-[-0.6px] text-[#212B3A]">{value}</p>
      <p className="text-xs font-semibold uppercase tracking-[0.6px] text-[#5F6368]">{caption}</p>
    </div>
  );
}

export default function AdminDashboard() {
  const { user } = useAuth();
  const { t, langCode } = useLanguage();

  // `activeTickets` already carries everything a "currently dispatched"
  // row needs (ticket number, priority flag, counter_id, status,
  // called_at) — this is the same data Admin's Queue Management uses
  // to show every terminal at once, reused here for the log.
  const { activeTickets, refresh: refreshQueue } = useQueue();

  // ===================================================
  // CURRENT USER
  // ===================================================

  const currentRole = normalizeRole(
    user?.role
  );

  const isSuperadmin =
    currentRole === 'superadmin';

  const currentDepartmentId =
    normalizeDepartmentId(user);

  const departmentPrefix =
    user?.department_prefix ||
    user?.departmentPrefix ||
    FALLBACK_DEPARTMENT_PREFIX;

  // ===================================================
  // FIRST-LOGIN SECURITY PIN SETUP
  // ===================================================
  //
  // A brand-new Admin/Superadmin account has no Security PIN yet.
  // This reuses the exact same "is a PIN configured?" check Settings
  // already runs (GET /security/pin/status, backed by the existing
  // security_pin table) — no separate "already asked" flag. That
  // means the prompt reappears on the next login if the admin
  // cancels without setting one, and stops for good once a PIN
  // actually exists.

  const [showPinSetupModal, setShowPinSetupModal] = useState(false);
  const [showPinSetupSuccess, setShowPinSetupSuccess] = useState(false);
  const [pinSetupSaving, setPinSetupSaving] = useState(false);
  const [pinSetupError, setPinSetupError] = useState('');
  const pinSetupCheckedRef = useRef(false);

  useEffect(() => {
    if (pinSetupCheckedRef.current) return;
    if (currentRole !== 'admin' && currentRole !== 'superadmin') return;

    const firebaseUser = auth.currentUser;
    if (!firebaseUser) return;

    pinSetupCheckedRef.current = true;

    getSecurityPinStatus(firebaseUser)
      .then((result) => {
        if (!result?.configured) {
          setShowPinSetupModal(true);
        }
      })
      .catch((error) => {
        console.warn('Unable to check Security PIN status:', error);
      });
  }, [currentRole, user]);

  async function handlePinSetupContinue(pin) {
    const firebaseUser = auth.currentUser;

    if (!firebaseUser) {
      setPinSetupError('Your authentication session is unavailable. Please log in again.');
      return;
    }

    try {
      setPinSetupError('');
      setPinSetupSaving(true);

      await setupSecurityPin(firebaseUser, pin);

      setShowPinSetupModal(false);
      setShowPinSetupSuccess(true);
    } catch (error) {
      console.error('Failed to set up Security PIN:', error);
      setPinSetupError(error?.message || 'Failed to set up your Security PIN.');
    } finally {
      setPinSetupSaving(false);
    }
  }

  // ===================================================
  // STATE
  // ===================================================

  // The filter the dashboard is showing (date window + terminals).
  // "Today" is resolved when a request is made (see manilaDate.js),
  // so a dashboard left open past midnight moves on to the new day.
  const [filter, setFilter] =
    useState(makeDefaultFilter);

  // Read inside fetch functions so a newly-applied filter is
  // used immediately, without restarting the 15s poll effect.
  const filterRef = useRef(filter);

  // Bumped on reset so the filter bar re-mounts with fresh controls.
  const [filterVersion, setFilterVersion] =
    useState(0);

  // Raw GET /api/dashboard/analytics answer for the applied date window.
  const [analytics, setAnalytics] =
    useState(null);

  // Lets an older request finish without overwriting a newer one.
  const requestRef = useRef(0);

  const [refreshing, setRefreshing] =
    useState(false);

  const [error, setError] =
    useState(null);

  const [loading, setLoading] =
    useState(true);

  const [staffLoading, setStaffLoading] =
    useState(true);

  const [staffLabel, setStaffLabel] =
    useState('--');

  const [terminalLoading, setTerminalLoading] =
    useState(true);

  // Raw lists (not just the derived "x/y" label) so the filter
  // and the dispatch log below can look up each terminal's prefix
  // and its assigned staff member's name.
  const [terminalRecords, setTerminalRecords] =
    useState([]);

  const [staffRecords, setStaffRecords] =
    useState([]);

  // ===================================================
  // LOAD DASHBOARD ANALYTICS
  // ===================================================
  //
  // GET /api/dashboard/analytics?startDate=&endDate=
  //
  // The server pins an admin to their own department, so no
  // department is sent. Terminals are filtered here rather than
  // with ?counterIds=, because the server would then drop every
  // waiting ticket (they have no terminal yet).
  const loadDashboard = async ({ silent = false } = {}) => {
    const requestId = ++requestRef.current;

    try {
      if (!silent) setRefreshing(true);
      setError("");

      if (!user) {
        throw new Error("Authenticated user is required.");
      }

      const firebaseUser = auth.currentUser;

      if (!firebaseUser) {
        throw new Error(
          "Firebase authentication session is not available."
        );
      }

      const { startDate, endDate } =
        resolveDashboardRange(filterRef.current);

      const data = await getDashboardAnalytics(
        firebaseUser,
        startDate,
        endDate
      );

      if (requestId !== requestRef.current) return;

      setAnalytics(data);
    } catch (err) {
      if (requestId !== requestRef.current) return;

      console.error(
        "Admin dashboard load error:",
        err
      );

      setError(
        err?.message ||
          "Failed to load dashboard data."
      );
    } finally {
      if (requestId === requestRef.current) {
        setRefreshing(false);
        setLoading(false);
      }
    }
  };

  // ===================================================
  // LOAD STAFF COUNT
  // ===================================================
  //
  // IMPORTANT:
  // This now uses backendApi.js.
  //
  // React
  //   ↓
  // backendApi.js
  //   ↓
  // Node.js
  //   ↓
  // MySQL / Firebase
  //
  // It no longer queries Supabase.
  async function loadStaffCount() {
  setStaffLoading(true);

  try {
    const firebaseUser = auth.currentUser;

    if (!firebaseUser) {
      throw new Error(
        "Firebase authentication session is not available."
      );
    }

    const users =
      await getUsers(firebaseUser);

    const userList =
      Array.isArray(users)
        ? users
        : [];

      // -----------------------------------------------
      // Only count Staff-role accounts.
      // -----------------------------------------------
      //
      // The dashboard's "Staff" stat should match the
      // Staff Management page, which only lists accounts
      // with the "Staff" role (not Admin/Superadmin).
      //
      // -----------------------------------------------

      let visibleUsers =
        userList.filter(
          (staff) =>
            normalizeRole(staff.role) === 'staff'
        );

      // -----------------------------------------------
      // Department Admin
      // -----------------------------------------------
      //
      // Admin should only count staff belonging to
      // their assigned department.
      //
      // Superadmin can see staff across all departments.
      //
      // -----------------------------------------------

      if (!isSuperadmin) {
        visibleUsers =
          visibleUsers.filter(
            (staff) =>
              Boolean(currentDepartmentId) &&
              normalizeDepartmentId(
                staff
              ) ===
              currentDepartmentId
          );
      }

      const activeCount =
        visibleUsers.filter(
          (staff) =>
            normalizeStatus(
              staff.status
            ) === 'active'
        ).length;

      setStaffLabel(
        `${activeCount}/${visibleUsers.length}`
      );

      setStaffRecords(visibleUsers);
    } catch (err) {
      console.error(
        'Staff count fetch failed:',
        err
      );

      setStaffLabel('--');
      setStaffRecords([]);
    } finally {
      setStaffLoading(false);
    }
  }

  // ===================================================
  // LOAD TERMINAL COUNT
  // ===================================================

  async function loadTerminalCount() {
    setTerminalLoading(true);

    try {
      const terminals =
        await getTerminals();

      const terminalList =
        Array.isArray(terminals)
          ? terminals
          : [];

      // -----------------------------------------------
      // Superadmin
      // -----------------------------------------------
      //
      // Superadmin can see the whole system.
      //
      // -----------------------------------------------

      let visibleTerminals =
        terminalList;

      // -----------------------------------------------
      // Department Admin
      // -----------------------------------------------
      //
      // Admin should only count terminals belonging to
      // their assigned department.
      //
      // -----------------------------------------------

      if (!isSuperadmin) {
        visibleTerminals =
          terminalList.filter(
            (terminal) =>
              String(terminal.department_id) ===
              String(currentDepartmentId)
          );
      }

      setTerminalRecords(visibleTerminals);
    } catch (err) {
      console.error(
        'Terminal count fetch failed:',
        err
      );

      setTerminalRecords([]);
    } finally {
      setTerminalLoading(false);
    }
  }

  // ===================================================
  // INITIAL LOAD + POLLING
  // ===================================================

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);

      await Promise.all([
        loadDashboard(),
        loadStaffCount(),
        loadTerminalCount(),
        refreshQueue(departmentPrefix),
      ]);

      if (cancelled) {
        return;
      }
    }

    load();

    // Refresh live queue data every 15 seconds. The dispatch log's
    // activeTickets is refreshed silently so it doesn't flash a
    // loading state on the rest of the dashboard.
    const poll =
      setInterval(
        () => {
          loadDashboard({ silent: true });
          refreshQueue(departmentPrefix, undefined, { silent: true });
        },
        15000
      );

    return () => {
      cancelled = true;
      clearInterval(poll);
    };

    // These functions intentionally use the current
    // department prefix / user scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
  departmentPrefix,
  currentDepartmentId,
  isSuperadmin,
  user,
]);

  // ===================================================
  // APPLY / RESET FILTER
  // ===================================================
  //
  // Staff and terminal numbers are a snapshot of the department,
  // not tied to a date, so only the analytics are re-requested.

  async function applyFilter(next) {
    const before = resolveDashboardRange(filterRef.current);
    const after = resolveDashboardRange(next);

    filterRef.current = next;
    setFilter(next);

    // A new date window: drop the old numbers instead of showing
    // them under the new label while the request is in flight.
    if (
      before.startDate !== after.startDate ||
      before.endDate !== after.endDate
    ) {
      setAnalytics(null);
      setLoading(true);
    }

    await loadDashboard();
  }

  async function handleReset() {
    setFilterVersion((version) => version + 1);
    await applyFilter(makeDefaultFilter());
  }

  // ===================================================
  // QUEUE DATA
  // ===================================================
  //
  // GET /api/dashboard/analytics returns one row per ticket issued in
  // the selected window (`queues`), already limited to this admin's
  // department. Every number below is counted from those rows so
  // the cards, the chart, the insights and the alerts all follow the same
  // filter. (The server's own `queue.waiting` ignores the date window.)
  //
  // If an older server answers without `queues`, the server's totals
  // are used and the terminal filter cannot narrow them.

  const selectedCounterIds = filter.counterIds;

  const hasRows = Array.isArray(analytics?.queues);

  const rows = useMemo(() => {
    if (!hasRows) return [];

    if (selectedCounterIds.length === 0) {
      return analytics.queues;
    }

    const selected = new Set(selectedCounterIds);

    // Waiting tickets have no terminal yet, so the terminal
    // filter leaves them in.
    return analytics.queues.filter(
      (row) =>
        row.status === 'waiting' ||
        selected.has(String(row.counter_id))
    );
  }, [analytics, hasRows, selectedCounterIds]);

  const stats = useMemo(() => {
    if (!hasRows) {
      const totals = analytics?.queue || {};

      return {
        waiting: totals.waiting ?? 0,
        serving: totals.serving ?? 0,
        completed: totals.completed ?? 0,
        skipped: totals.skipped ?? 0,
        averageWait: totals.averageWaitMinutes ?? 0,
      };
    }

    const counts = {
      waiting: 0,
      serving: 0,
      completed: 0,
      skipped: 0,
    };

    let waitSeconds = 0;
    let waitedTickets = 0;

    rows.forEach((row) => {
      if (row.status === 'waiting') counts.waiting += 1;
      else if (row.status === 'called' || row.status === 'serving') counts.serving += 1;
      else if (row.status === 'completed') counts.completed += 1;
      else if (row.status === 'cancelled') counts.skipped += 1;

      if (row.issued_at && row.called_at) {
        const seconds =
          (new Date(row.called_at) - new Date(row.issued_at)) / 1000;

        if (Number.isFinite(seconds) && seconds >= 0) {
          waitSeconds += seconds;
          waitedTickets += 1;
        }
      }
    });

    return {
      ...counts,
      averageWait:
        waitedTickets > 0
          ? Math.round(waitSeconds / waitedTickets / 60)
          : 0,
    };
  }, [analytics, hasRows, rows]);

  // Terminals offered by the filter (this department only).
  const terminalOptions = useMemo(
    () =>
      terminalRecords.map((terminal) => ({
        id: String(terminal.counter_id),
        name:
          terminal.prefix ||
          `Terminal ${terminal.counter_number}`,
      })),
    [terminalRecords]
  );

  const terminalCardValue = useMemo(() => {
    if (selectedCounterIds.length === 0) {
      return `${analytics?.terminals?.active ?? 0}/${analytics?.terminals?.total ?? 0}`;
    }

    const selected = new Set(selectedCounterIds);

    const chosen = terminalRecords.filter((terminal) =>
      selected.has(String(terminal.counter_id))
    );

    const active = chosen.filter(
      (terminal) => normalizeStatus(terminal.status) === 'active'
    ).length;

    return `${active}/${chosen.length}`;
  }, [analytics, selectedCounterIds, terminalRecords]);

  // With terminals selected, "staff" means the people assigned
  // to those terminals; otherwise it is the whole department.
  const staffCardValue = useMemo(() => {
    if (selectedCounterIds.length === 0) return staffLabel;

    const selected = new Set(selectedCounterIds);

    const assigned = new Set(
      terminalRecords
        .filter(
          (terminal) =>
            selected.has(String(terminal.counter_id)) &&
            terminal.assigned_staff_id
        )
        .map((terminal) => String(terminal.assigned_staff_id))
    );

    const chosen = staffRecords.filter((staff) =>
      assigned.has(String(staff?.user_id ?? staff?.id))
    );

    const active = chosen.filter(
      (staff) => normalizeStatus(staff.status) === 'active'
    ).length;

    return `${active}/${chosen.length}`;
  }, [selectedCounterIds, staffLabel, staffRecords, terminalRecords]);

  // ===================================================
  // RECENT ALERTS
  // ===================================================
  //
  // "Ticket issued" / "ticket completed" events for tickets in the
  // selected window, newest first. Built from the same rows as the
  // numbers above, so the list follows the date and terminal filter.

  const alerts = useMemo(() => {
    const events = [];

    rows.forEach((row) => {
      if (row.issued_at) {
        events.push({
          id: `issued-${row.queue_id}`,
          kind: 'issued',
          number: row.queue_number,
          at: row.issued_at,
        });
      }

      if (row.completed_at) {
        events.push({
          id: `completed-${row.queue_id}`,
          kind: 'completed',
          number: row.queue_number,
          at: row.completed_at,
        });
      }
    });

    return events
      .sort((a, b) => new Date(b.at) - new Date(a.at))
      .slice(0, 100);
  }, [rows]);

  // ===================================================
  // QUEUE DISTRIBUTION
  // ===================================================

  const distribution = [
    {
      label: 'Waiting',
      labelKey: 'dashboard.waitingLabel',
      value: Number(
        stats.waiting || 0
      ),
      color: 'var(--admin-chart-waiting)',
    },

    {
      label: 'Completed',
      labelKey: 'common.stat.completed',
      value: Number(
        stats.completed || 0
      ),
      color: 'var(--admin-chart-completed)',
    },

    {
      label: 'Serving',
      labelKey: 'dashboard.servingLabel',
      value: Number(
        stats.serving || 0
      ),
      color: 'var(--admin-chart-serving)',
    },
  ];

  const distributionTotal = distribution.reduce(
    (sum, slice) => sum + slice.value,
    0
  );

  const hasDistributionData =
    distribution.some(
      (slice) =>
        slice.value > 0
    );

  // ===================================================
  // TERMINAL DISPATCH LOG
  // ===================================================
  //
  // Every terminal currently serving a patient, most recently
  // called first. `activeTickets` already carries the ticket number,
  // priority flag, counter_id and status — this just adds the
  // terminal's display label and its assigned staff member's name.
  //

  const terminalByCounterId = useMemo(() => {
    const map = {};

    terminalRecords.forEach((terminal) => {
      if (terminal?.counter_id) {
        map[String(terminal.counter_id)] = terminal;
      }
    });

    return map;
  }, [terminalRecords]);

  const staffById = useMemo(() => {
    const map = {};

    staffRecords.forEach((staff) => {
      const staffId = staff?.user_id ?? staff?.id;

      if (staffId) {
        map[String(staffId)] = staff;
      }
    });

    return map;
  }, [staffRecords]);

  // This log is the live state (who is being called/served right now),
  // so it is not date-based; it only follows the terminal filter.
  const dispatchLog = useMemo(() => {
    const selected = new Set(selectedCounterIds);

    return [...activeTickets]
      .filter(
        (ticket) =>
          ticket?.counterId &&
          (selected.size === 0 ||
            selected.has(String(ticket.counterId)))
      )
      .sort(
        (a, b) =>
          new Date(b.calledAt || 0).getTime() -
          new Date(a.calledAt || 0).getTime()
      )
      .slice(0, 8)
      .map((ticket) => {
        const terminal =
          terminalByCounterId[String(ticket.counterId)] || null;

        const terminalLabelText = terminal
          ? terminal.prefix || `Terminal ${terminal.counter_number}`
          : ticket.terminal || '--';

        const operator = terminal?.assigned_staff_id
          ? staffById[String(terminal.assigned_staff_id)]
          : null;

        const operatorName = operator
          ? `${operator.first_name || ''} ${operator.last_name || ''}`.trim()
          : '';

        const time = ticket.calledAt
          ? new Date(ticket.calledAt).toLocaleTimeString([], {
              hour: 'numeric',
              minute: '2-digit',
            })
          : '--';

        const statusText =
          ticket.status === 'serving'
            ? 'Serving'
            : ticket.status === 'called'
              ? 'Called'
              : ticket.status || '--';

        return {
          key: ticket.dbId || ticket.uniqueKey,
          time,
          ticketNumber: ticket.id,
          isPriority: ticket.isPriority,
          terminalLabel: terminalLabelText,
          operatorName,
          statusText,
        };
      });
  }, [activeTickets, terminalByCounterId, staffById, selectedCounterIds]);

  // ===================================================
  // AI INSIGHTS
  // ===================================================

  const insightsReady =
    !loading && !staffLoading && !terminalLoading;

  const insights = insightsReady
    ? buildInsights({
        waiting: stats.waiting,
        skipped: stats.skipped,
        completed: stats.completed,
        staffLabel: staffCardValue,
        t,
      })
    : [];

  // ===================================================
  // SELECTED PERIOD (Manila time)
  // ===================================================

  const todayKey = manilaTodayKey();

  const appliedRange = resolveDashboardRange(filter);

  const isTodayOnly =
    appliedRange.startDate === todayKey &&
    appliedRange.endDate === todayKey;

  const rangeSubtitle = isTodayOnly
    ? `${t('common.today')} · ${formatLongDate(
        keyToDate(todayKey),
        langCode
      )}`
    : formatFilterLabel(filter, t('common.today'), langCode);

  // The server pins an admin to one department; show which.
  const departmentName =
    analytics?.department?.name ||
    (typeof user?.department === 'string'
      ? user.department
      : user?.department?.name) ||
    '';

  // ===================================================
  // RENDER
  // ===================================================

  return (
    <div className="min-w-0">

      {/* =================================================
          HEADER
      ================================================= */}

      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">

        <div>
          <h1 className="text-[30px] font-bold leading-[38px] tracking-[-0.6px] text-[#212B3A]">
            {t('dashboard.title')}
          </h1>

          <p className="mt-1 text-base text-[#44474C]">
            {rangeSubtitle}
          </p>
        </div>

        {/* FILTER: date window + terminals (department is locked) */}

        <DashboardFilter
          key={filterVersion}
          applied={filter}
          onApply={applyFilter}
          onReset={handleReset}
          terminalOptions={terminalOptions}
          departmentName={departmentName}
          busy={refreshing}
        />
      </div>

      {/* =================================================
          ERROR
      ================================================= */}

      {error && (
        <div className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-[#9D0A0E]">
          {error}
        </div>
      )}

      {/* =================================================
          STAT CARDS
      ================================================= */}

      <div className="mb-8 grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-6">

        <DashboardStatCard
          label={t('common.stat.totalWaiting')}
          value={
            loading
              ? '…'
              : String(
                  stats.waiting || 0
                )
          }
          caption={t('common.stat.acrossAllDepartments')}
          icon={Users}
        />

              <DashboardStatCard
          label="Average Wait"
          value={loading ? '…' : `${stats.averageWait || 0}m`}
          caption="Average patient wait"
          icon={Clock3}
        />

        <DashboardStatCard
          label={t('common.stat.skipped')}
          value={
            loading
              ? '…'
              : String(
                  stats.skipped || 0
                )
          }
          caption={t('common.stat.skippedQueuing')}
          icon={Undo2}
        />

        <DashboardStatCard
          label={t('common.stat.completed')}
          value={
            loading
              ? '…'
              : String(
                  stats.completed || 0
                )
          }
          caption={t('common.stat.completedQueuing')}
          icon={CheckCircle2}
        />

        <DashboardStatCard
          label={t('common.stat.staff')}
          value={
            staffLoading
              ? '…'
              : staffCardValue
          }
          caption={
            selectedCounterIds.length > 0
              ? t('dashboard.stat.staffOnTerminals')
              : t('dashboard.stat.staffOnDuty')
          }
          icon={IdCard}
        />

      <DashboardStatCard
        label="Terminal"
        value={loading || terminalLoading ? '…' : terminalCardValue}
        caption="Active terminals / total"
        icon={Monitor}
      />
      </div>

      {/* =================================================
          MAIN DASHBOARD GRID
      ================================================= */}

      <div className="grid gap-4 lg:grid-cols-3">

        {/* =================================================
            AI-ASSISTED INSIGHTS
        ================================================= */}

        <section className="rounded-xl border border-[#C3C6D7] bg-white p-5">

          <div className="mb-3 flex items-center gap-2">

            <Sparkles
              size={15}
              className="text-[#9D0A0E]"
            />

            <h2 className="text-lg font-semibold text-[#1F2937]">
              {t('dashboard.aiInsights')}
            </h2>
          </div>

          {!insightsReady && (
            <p className="py-3 text-center text-xs text-slate-400">
              {t('dashboard.analyzing')}
            </p>
          )}

          {insightsReady && (
            <ul className="space-y-2.5">

              {insights.map(
                ({ icon: InsightIcon, message }, index) => (
                  <li
                    key={index}
                    className="flex items-start gap-2 text-sm text-[#4B5563]"
                  >
                    <InsightIcon
                      size={13}
                      className="mt-0.5 shrink-0 text-[#9D0A0E]/70"
                    />

                    <span>
                      {message}
                    </span>
                  </li>
                )
              )}
            </ul>
          )}
        </section>

        {/* =================================================
            RECENT ALERTS
        ================================================= */}

        {/*
          The card never grows with its list. On a single column it is capped
          at 22rem; from lg up the list is taken out of the grid row's height
          calculation (absolute), so the row is as tall as the two cards next
          to it and only the list scrolls. The header stays put.
        */}

        <section className="relative flex max-h-[22rem] min-h-[18rem] flex-col rounded-xl border border-[#C3C6D7] bg-white p-5 lg:max-h-none lg:min-h-0 lg:p-0">

          <div className="flex min-h-0 flex-1 flex-col lg:absolute lg:inset-0 lg:p-5">

            <div className="mb-3 flex shrink-0 items-center justify-between">

              <h2 className="text-lg font-semibold text-[#1F2937]">
                {t('dashboard.recentAlerts')}
              </h2>

              <MoreHorizontal
                size={15}
                className="text-slate-400"
              />
            </div>

            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">

              {loading && (
                <p className="py-6 text-center text-xs text-slate-400">
                  {t('dashboard.loadingAlerts')}
                </p>
              )}

              {!loading &&
                alerts.map((alert) => {
                  const completed = alert.kind === 'completed';
                  const Icon = completed ? CheckCircle2 : Info;

                  return (
                    <div
                      key={alert.id}
                      className="flex gap-2 rounded-md border border-[#E5E7EB] bg-[#F8F9FA] px-2.5 py-2"
                    >
                      <Icon
                        size={13}
                        className={`mt-0.5 shrink-0 ${
                          completed
                            ? 'text-emerald-700'
                            : 'text-[#9D0A0E]'
                        }`}
                      />

                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[#1F2937]">
                          {t(
                            completed
                              ? 'dashboard.alertCompleted'
                              : 'dashboard.alertIssued'
                          )}
                        </p>

                        <p className="mt-0.5 break-words text-xs text-[#4B5563]">
                          {t('dashboard.alertTicket', {
                            number: alert.number,
                          })}
                        </p>
                      </div>
                    </div>
                  );
                })}

              {!loading &&
                alerts.length === 0 && (
                  <p className="py-6 text-center text-xs text-slate-400">
                    {t('dashboard.noRecentAlerts')}
                  </p>
                )}
            </div>
          </div>
        </section>

        {/* =================================================
            QUEUE STATUS DISTRIBUTION
        ================================================= */}

        <section className="rounded-xl border border-[#C3C6D7] bg-white p-5">

          <h2 className="mb-4 text-sm font-bold text-[#1F2937]">
            {t('dashboard.queueDistribution')}
          </h2>

          <div className="flex items-center justify-center gap-8 py-5">

            <DonutChart
              slices={
                distribution
              }
            />

            <div className="space-y-3 text-sm font-semibold text-[#4B5563]">

              {distribution.map(
                (slice) => (
                  <div
                    key={
                      slice.label
                    }
                    className="flex items-center gap-2"
                  >

                    <span
                      className="h-3 w-3 rounded-full"
                      style={{
                        backgroundColor:
                          slice.color,
                      }}
                    />

                    {t(slice.labelKey)}{' '}
                    (
                    {loading
                      ? '…'
                      : `${
                          distributionTotal > 0
                            ? Math.round((slice.value / distributionTotal) * 100)
                            : 0
                        }%`}
                    )
                  </div>
                )
              )}
            </div>
          </div>

          {!loading &&
            !hasDistributionData && (
              <p className="text-center text-[10px] text-slate-400">
                {t(
                  isTodayOnly
                    ? 'dashboard.noActivityToday'
                    : 'dashboard.noActivityRange'
                )}
              </p>
            )}
        </section>
      </div>

      {/* =================================================
          TERMINAL DISPATCH LOG
      ================================================= */}

      <section className="mt-4 rounded-xl border border-[#C3C6D7] bg-white p-5">

        <div className="mb-3 flex items-center justify-between">

          <div>
            <h2 className="text-lg font-semibold text-[#1F2937]">
              Terminal Dispatch Log
            </h2>
            <p className="mt-0.5 text-[11px] text-[#4B5563]">
              Recent ticket call actions executed by active terminal counters.
            </p>
          </div>

          <button
            type="button"
            onClick={() => refreshQueue(departmentPrefix)}
            className="flex h-8 items-center gap-1.5 rounded-md border border-[#E5E7EB] bg-white px-3 text-[11px] font-semibold text-[#4B5563] hover:bg-[#F1F3F5]"
          >
            <RefreshCw size={11} />
            Refresh Log
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead>
              <tr className="border-b border-[#E5E7EB] text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                <th className="py-2 pr-4 font-semibold">Time</th>
                <th className="py-2 pr-4 font-semibold">Ticket</th>
                <th className="py-2 pr-4 font-semibold">Category</th>
                <th className="py-2 pr-4 font-semibold">Terminal</th>
                <th className="py-2 pr-4 font-semibold">Staff Operator</th>
                <th className="py-2 pr-4 font-semibold">Status</th>
              </tr>
            </thead>

            <tbody className="divide-y divide-[#F1F3F5]">
              {loading && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-[11px] text-slate-400">
                    Loading dispatch log…
                  </td>
                </tr>
              )}

              {!loading && dispatchLog.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-[11px] text-slate-400">
                    No terminals are currently dispatching a patient.
                  </td>
                </tr>
              )}

              {!loading &&
                dispatchLog.map((row) => (
                  <tr key={row.key} className="text-[#1F2937]">
                    <td className="py-2.5 pr-4 text-[11px] text-[#4B5563]">
                      {row.time}
                    </td>

                    <td
                      className={`py-2.5 pr-4 text-[11px] font-bold ${
                        row.isPriority ? 'text-[#9D0A0E]' : 'text-[#1F2937]'
                      }`}
                    >
                      {row.ticketNumber}
                    </td>

                    <td className="py-2.5 pr-4">
                      <span
                        className={`rounded px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide ${
                          row.isPriority
                            ? 'bg-[#9D0A0E] text-white'
                            : 'bg-slate-200/70 text-slate-700'
                        }`}
                      >
                        {row.isPriority ? 'Priority' : 'Regular'}
                      </span>
                    </td>

                    <td className="py-2.5 pr-4 text-[11px] text-[#4B5563]">
                      {row.terminalLabel}
                    </td>

                    <td className="py-2.5 pr-4 text-[11px] text-[#4B5563]">
                      {row.operatorName || '—'}
                    </td>

                    <td className="py-2.5 pr-4">
                      <span className="flex items-center gap-1.5 text-[11px] font-medium text-[#16A34A]">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" />
                        {row.statusText}
                      </span>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* =================================================
          FOOTER STATUS
      ================================================= */}

      <div className="mt-4 flex items-center gap-2 text-xs text-slate-400">

        <Bell size={12} />

        <span>
          {t('dashboard.footer', { prefix: departmentPrefix })}
        </span>
      </div>

      {/* =================================================
          FIRST-LOGIN SECURITY PIN SETUP
      ================================================= */}

      {showPinSetupModal && (
        <SettingsExactCreatePinModal
          requireVerificationCode={false}
          showStepBadge={false}
          ctaLabel="Set Up PIN"
          saving={pinSetupSaving}
          serverError={pinSetupError}
          onClose={() => setShowPinSetupModal(false)}
          onContinue={handlePinSetupContinue}
        />
      )}

      {showPinSetupSuccess && (
        <SettingsExactPinSuccessModal
          title="Admin PIN Set Successfully"
          message="Your Admin PIN can now be used to authorize protected system actions."
          configuredByLabel={isSuperadmin ? 'Super Admin' : 'Admin'}
          onClose={() => setShowPinSetupSuccess(false)}
        />
      )}
    </div>
  );
}
