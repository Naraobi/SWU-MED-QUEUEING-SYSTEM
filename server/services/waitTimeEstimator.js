/*
 * Wait-time estimator. Replaces the external n8n workflow.
 *
 * Keeps one ai_queue_prediction row per department, re-stamped with today's
 * date on every save (same columns n8n used; see savePrediction), and gives
 * each waiting ticket its own estimate, in seconds:
 *
 *   wait = (time left for everyone at a terminal now
 *           + people waiting ahead of me x service time)
 *          / active terminals                  (minimum 30 s while waiting)
 *
 * Service time starts at the department's est_time and moves toward the real
 * average as completed visits come in (see blendServiceMinutes).
 *
 * "Today" is CURDATE(); the MySQL session is pinned to Manila time
 * (config/mysql.js), same as staffQueueRoutes.js. "Ahead" uses the call-next
 * order: priority first, then queue_sequence. Nothing here is cached: every
 * call reads est_time and the queue fresh from MySQL.
 */
const crypto = require("crypto");
const pool = require("../config/mysql");

const RECENT_DAYS = 14;
// Durations outside this window are test clicks (too short) or
// forgotten/abandoned tickets (too long), not real visits.
const MIN_VISIT_MINUTES = 1;
const MAX_VISIT_MINUTES = 240;
// How many real visits the configured est_time is "worth". With k = 5 the
// first few visits barely move the estimate; after ~20 it is mostly real data.
const BLEND_WEIGHT_K = 5;
// The service time used for estimates never goes below this.
const MIN_SERVICE_MINUTES = 1;
// Used only when a department has no est_time configured.
const DEFAULT_SERVICE_MINUTES = 5;
// A ticket that is still waiting never shows less than this.
const MIN_WAIT_SECONDS = 30;
// Tracker polls refresh ai_queue_prediction at most this often per department.
const POLL_REFRESH_MS = 15 * 1000;

function toPositive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

/*
 * Pure: blend the configured est_time with real data,
 *   blended = (k * prior + n * observedAvg) / (k + n)
 * applied twice: est_time -> past 14 days (not today) -> today. Today counts
 * most once it has visits; the past days keep a quiet morning from swinging.
 */
function blendServiceMinutes({ estTime, recent, today, k = BLEND_WEIGHT_K }) {
  const configured = toPositive(estTime);
  const start = configured || DEFAULT_SERVICE_MINUTES;

  const blend = (prior, sample) => {
    const n = Math.max(0, Math.floor(Number(sample?.count) || 0));
    const average = toPositive(sample?.minutes);
    return n > 0 && average > 0 ? (k * prior + n * average) / (k + n) : prior;
  };

  const recentCount = toPositive(recent?.minutes) ? Math.floor(Number(recent?.count) || 0) : 0;
  const todayCount = toPositive(today?.minutes) ? Math.floor(Number(today?.count) || 0) : 0;
  const afterRecent = blend(start, recent);
  const minutes = Math.max(MIN_SERVICE_MINUTES, blend(afterRecent, today));

  return {
    minutes,
    estTime: start,
    estTimeSource: configured ? "est_time" : "default",
    recentCount,
    todayCount,
    sampleCount: recentCount + todayCount,
  };
}

// Pure: one ticket's wait in whole seconds. 0 once it is no longer waiting.
function estimateWaitSeconds({
  waitingAhead,
  serviceSeconds,
  activeStaffCount,
  servingRemainingSeconds = 0,
  isWaiting = true,
}) {
  if (!isWaiting) return 0;
  const ahead = Math.max(0, Math.floor(Number(waitingAhead) || 0));
  const lanes = Math.max(1, Math.floor(Number(activeStaffCount) || 0));
  const seconds =
    (toPositive(servingRemainingSeconds) + ahead * toPositive(serviceSeconds)) / lanes;
  return Math.max(MIN_WAIT_SECONDS, Number.isFinite(seconds) ? Math.round(seconds) : 0);
}

// Old minute fields: round up so a short wait never reads as 0.
function minutesFromSeconds(seconds) {
  return seconds > 0 ? Math.ceil(seconds / 60) : 0;
}

// Same rules as src/queue/utils/formatWait.js (used by the test script).
function formatWaitSeconds(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total < 60) return `~${total} sec`;
  const minutes = Math.max(1, Math.round(total / 60));
  if (minutes < 60) return `~${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `~${hours} hr ${rest} min` : `~${hours} hr`;
}

async function getServiceTime(departmentId, estTime) {
  const durationSql = `TIMESTAMPDIFF(SECOND, service_began_at, completed_at) / 60`;
  const baseWhere = `
    department_id = ?
    AND status = 'completed'
    AND service_began_at IS NOT NULL
    AND completed_at IS NOT NULL
    AND ${durationSql} >= ${MIN_VISIT_MINUTES}
    AND ${durationSql} <= ${MAX_VISIT_MINUTES}`;

  const [[today]] = await pool.query(
    `SELECT AVG(${durationSql}) AS minutes, COUNT(*) AS count FROM queue_ticket
     WHERE ${baseWhere} AND DATE(completed_at) = CURDATE()`,
    [departmentId]
  );

  const [[recent]] = await pool.query(
    `SELECT AVG(${durationSql}) AS minutes, COUNT(*) AS count FROM queue_ticket
     WHERE ${baseWhere}
       AND completed_at >= DATE_SUB(CURDATE(), INTERVAL ${RECENT_DAYS} DAY)
       AND completed_at < CURDATE()`,
    [departmentId]
  );

  return { ...blendServiceMinutes({ estTime, recent, today }), today, recent };
}

// Everything about a department's queue right now, minus any one ticket's position.
async function getDepartmentSnapshot(departmentId) {
  const [[department]] = await pool.query(
    `SELECT department_id, name, prefix, est_time FROM department WHERE department_id = ? LIMIT 1`,
    [departmentId]
  );
  if (!department) return null;

  const [[counts]] = await pool.query(
    `SELECT
       SUM(status = 'waiting') AS queue_length,
       SUM(status = 'waiting' AND is_priority = 1) AS priority_count
     FROM queue_ticket
     WHERE department_id = ? AND DATE(issued_at) = CURDATE()`,
    [departmentId]
  );

  // A terminal counts when it is active and a staff member is signed in to it.
  const [[staff]] = await pool.query(
    `SELECT COUNT(*) AS active_staff_count FROM counter
     WHERE department_id = ? AND status = 'active' AND assigned_staff_id IS NOT NULL`,
    [departmentId]
  );

  const service = await getServiceTime(departmentId, department.est_time);
  const serviceSeconds = Math.round(service.minutes * 60);

  const [[waits]] = await pool.query(
    `SELECT AVG(TIMESTAMPDIFF(SECOND, issued_at, called_at) / 60) AS minutes
     FROM queue_ticket
     WHERE department_id = ? AND DATE(issued_at) = CURDATE()
       AND called_at IS NOT NULL AND called_at >= issued_at`,
    [departmentId]
  );

  // Time left for patients at a terminal now. "called" has not started yet,
  // so the whole visit is still ahead of them.
  const [inService] = await pool.query(
    `SELECT status, TIMESTAMPDIFF(SECOND, service_began_at, NOW()) AS elapsed_seconds
     FROM queue_ticket
     WHERE department_id = ? AND DATE(issued_at) = CURDATE() AND status IN ('called', 'serving')`,
    [departmentId]
  );
  const servingRemainingSeconds = inService.reduce((total, row) => {
    const elapsed = row.status === "serving" ? toPositive(row.elapsed_seconds) : 0;
    return total + Math.max(0, serviceSeconds - elapsed);
  }, 0);

  const snapshot = {
    department_id: department.department_id,
    department: department.name,
    prefix: department.prefix,
    est_time: service.estTime,
    est_time_source: service.estTimeSource,
    sample_count: service.sampleCount,
    today_count: service.todayCount,
    today_avg_minutes: toPositive(service.today?.minutes),
    recent_count: service.recentCount,
    recent_avg_minutes: toPositive(service.recent?.minutes),
    queue_length: Number(counts?.queue_length) || 0,
    priority_count: Number(counts?.priority_count) || 0,
    active_staff_count: Number(staff?.active_staff_count) || 0,
    avg_service_minutes: Number(service.minutes.toFixed(2)),
    service_seconds: serviceSeconds,
    avg_waiting_minutes: Number(toPositive(waits?.minutes).toFixed(2)),
    serving_count: inService.length,
    serving_remaining_seconds: servingRemainingSeconds,
  };

  // Department-level figure: what a new, non-priority ticket would wait now.
  snapshot.predicted_waiting_seconds = waitSecondsFor(snapshot, snapshot.queue_length);
  snapshot.predicted_waiting_time = minutesFromSeconds(snapshot.predicted_waiting_seconds);

  return snapshot;
}

function waitSecondsFor(snapshot, waitingAhead) {
  return estimateWaitSeconds({
    waitingAhead,
    serviceSeconds: snapshot.service_seconds,
    activeStaffCount: snapshot.active_staff_count,
    servingRemainingSeconds: snapshot.serving_remaining_seconds,
  });
}

function withMinutes(result) {
  return { ...result, estimatedWaitMinutes: minutesFromSeconds(result.estimatedWaitSeconds) };
}

// Estimate for someone about to take a ticket (kiosk confirm screen).
// A priority ticket only queues behind the priority tickets already waiting.
async function estimateForNewTicket(departmentId, isPriority = false) {
  const snapshot = await getDepartmentSnapshot(departmentId);
  if (!snapshot) return null;
  const waitingAhead = isPriority ? snapshot.priority_count : snapshot.queue_length;
  return withMinutes({
    status: "new",
    waitingAhead,
    estimatedWaitSeconds: waitSecondsFor(snapshot, waitingAhead),
    snapshot,
  });
}

// Estimate for an existing ticket. 0 seconds once it is no longer waiting.
async function estimateForTicket(queueId) {
  const [[ticket]] = await pool.query(
    `SELECT queue_id, department_id, queue_sequence, is_priority, status
     FROM queue_ticket WHERE queue_id = ? LIMIT 1`,
    [queueId]
  );
  if (!ticket) return null;

  const snapshot = await getDepartmentSnapshot(ticket.department_id);
  if (!snapshot) return null;

  if (ticket.status !== "waiting") {
    return withMinutes({ status: ticket.status, waitingAhead: 0, estimatedWaitSeconds: 0, snapshot });
  }

  const isPriority = Number(ticket.is_priority) === 1 ? 1 : 0;
  const [[ahead]] = await pool.query(
    `SELECT COUNT(*) AS waiting_ahead FROM queue_ticket
     WHERE department_id = ? AND DATE(issued_at) = CURDATE() AND status = 'waiting'
       AND queue_id <> ?
       AND (is_priority > ? OR (is_priority = ? AND queue_sequence < ?))`,
    [ticket.department_id, ticket.queue_id, isPriority, isPriority, ticket.queue_sequence]
  );
  const waitingAhead = Number(ahead?.waiting_ahead) || 0;

  return withMinutes({
    status: ticket.status,
    waitingAhead,
    estimatedWaitSeconds: waitSecondsFor(snapshot, waitingAhead),
    snapshot,
  });
}

// prediction_id's type isn't in the repo, so read it once from the live schema.
let predictionIdColumnPromise = null;
function getPredictionIdColumn() {
  predictionIdColumnPromise ||= pool
    .query(
      `SELECT DATA_TYPE AS type, EXTRA AS extra, CHARACTER_MAXIMUM_LENGTH AS maxLength
       FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ai_queue_prediction'
         AND COLUMN_NAME = 'prediction_id'`
    )
    .then(([rows]) => rows[0] || { extra: "auto_increment" })
    .catch((error) => {
      predictionIdColumnPromise = null;
      throw error;
    });
  return predictionIdColumnPromise;
}

/*
 * One upsert. The live table has UNIQUE `unique_department` (department_id),
 * so a department keeps a single row that is re-stamped with today's date;
 * the same statement also works if the key is ever (department_id, prediction_date).
 * On a duplicate, prediction_id and generated_at are kept.
 * Readers filter on prediction_date = CURDATE(), so a row last written on an
 * earlier day counts as "no prediction yet" rather than as today's numbers.
 */
async function savePrediction(snapshot) {
  const values = [
    snapshot.queue_length,
    snapshot.priority_count,
    snapshot.active_staff_count,
    snapshot.avg_service_minutes,
    snapshot.avg_waiting_minutes,
    snapshot.predicted_waiting_time,
  ];

  const columns = `department_id, prediction_date, queue_length, priority_count,
    active_staff_count, avg_service_minutes, avg_waiting_minutes,
    predicted_waiting_time, generated_at, updated_at`;

  // Explicit parameters rather than VALUES(): deprecated in MySQL 8 and
  // ambiguous in the INSERT ... SELECT form below.
  const onDuplicate = `
    ON DUPLICATE KEY UPDATE
      prediction_date = CURDATE(),
      queue_length = ?, priority_count = ?, active_staff_count = ?,
      avg_service_minutes = ?, avg_waiting_minutes = ?, predicted_waiting_time = ?,
      updated_at = NOW()`;

  const params = [snapshot.department_id, ...values, ...values];
  const idColumn = await getPredictionIdColumn();

  if (/auto_increment/i.test(idColumn.extra || "")) {
    await pool.query(
      `INSERT INTO ai_queue_prediction (${columns})
       VALUES (?, CURDATE(), ?, ?, ?, ?, ?, ?, NOW(), NOW())
       ${onDuplicate}`,
      params
    );
  } else if (/char|text/i.test(idColumn.type || "")) {
    const id = crypto.randomUUID().slice(0, Number(idColumn.maxLength) || 36);
    await pool.query(
      `INSERT INTO ai_queue_prediction (prediction_id, ${columns})
       VALUES (?, ?, CURDATE(), ?, ?, ?, ?, ?, ?, NOW(), NOW())
       ${onDuplicate}`,
      [id, ...params]
    );
  } else {
    await pool.query(
      `INSERT INTO ai_queue_prediction (prediction_id, ${columns})
       SELECT COALESCE(MAX(prediction_id), 0) + 1, ?, CURDATE(), ?, ?, ?, ?, ?, ?, NOW(), NOW()
       FROM ai_queue_prediction
       ${onDuplicate}`,
      params
    );
  }
}

// Last service time written to the log, per department. Compared against the
// last LOGGED value so a slow drift still gets logged once it adds up.
const loggedServiceMinutes = new Map();
const SERVICE_LOG_THRESHOLD_MINUTES = 0.5;

function logServiceTimeChange(snapshot) {
  const key = String(snapshot.department_id);
  const previous = loggedServiceMinutes.get(key);
  const current = snapshot.avg_service_minutes;

  if (previous === undefined) {
    loggedServiceMinutes.set(key, current); // first value since server start
    return;
  }

  if (Math.abs(current - previous) > SERVICE_LOG_THRESHOLD_MINUTES) {
    loggedServiceMinutes.set(key, current);
    console.log(
      `[WAIT ESTIMATOR] ${snapshot.department}: service time ${previous.toFixed(2)} -> ${current.toFixed(2)} min (n=${snapshot.sample_count}, est_time=${snapshot.est_time})`
    );
  }
}

async function recalculateDepartment(departmentId) {
  const snapshot = await getDepartmentSnapshot(departmentId);
  if (snapshot) {
    logServiceTimeChange(snapshot);
    await savePrediction(snapshot);
  }
  return snapshot;
}

// Read-only: the service time each department is using right now, for the
// SuperAdmin settings screen. realDataShare = n / (k + n), 0..1.
async function getServiceTimes() {
  const [departments] = await pool.query(
    "SELECT department_id, name, est_time FROM department ORDER BY name"
  );

  return Promise.all(
    departments.map(async (department) => {
      const service = await getServiceTime(department.department_id, department.est_time);
      return {
        department_id: department.department_id,
        name: department.name,
        est_time: service.estTime,
        service_minutes: Number(service.minutes.toFixed(2)),
        sample_count: service.sampleCount,
        real_data_share: Number(
          (service.sampleCount / (BLEND_WEIGHT_K + service.sampleCount)).toFixed(2)
        ),
      };
    })
  );
}

// One recalculation per department at a time; bursts (e.g. a reset of 30
// tickets) collapse into one extra run.
const running = new Map();
const lastStarted = new Map();

function scheduleRecalculation(departmentId) {
  if (!departmentId) return Promise.resolve();
  lastStarted.set(String(departmentId), Date.now());
  const state = running.get(departmentId);
  if (state) {
    state.again = true;
    return state.promise;
  }

  const entry = { again: false, promise: null };
  running.set(departmentId, entry);
  entry.promise = (async () => {
    try {
      do {
        entry.again = false;
        try {
          await recalculateDepartment(departmentId);
        } catch (error) {
          console.error("[WAIT ESTIMATOR] Recalculation failed", {
            department_id: departmentId,
            error: error.message,
          });
        }
      } while (entry.again);
    } finally {
      running.delete(departmentId);
    }
  })();
  return entry.promise;
}

// For tracker polls: many phones poll every 5 s, so refresh the table at most
// every POLL_REFRESH_MS per department. (The tracker's own estimate is always live.)
function refreshIfStale(departmentId) {
  const last = lastStarted.get(String(departmentId)) || 0;
  if (Date.now() - last < POLL_REFRESH_MS) return Promise.resolve();
  return scheduleRecalculation(departmentId);
}

module.exports = {
  BLEND_WEIGHT_K,
  MIN_WAIT_SECONDS,
  blendServiceMinutes,
  estimateWaitSeconds,
  minutesFromSeconds,
  formatWaitSeconds,
  getDepartmentSnapshot,
  estimateForNewTicket,
  estimateForTicket,
  recalculateDepartment,
  scheduleRecalculation,
  refreshIfStale,
  getServiceTimes,
};
