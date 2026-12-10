/*
 * Wait-time estimator. Replaces the external n8n workflow.
 *
 * Writes one ai_queue_prediction row per department per day (same columns n8n
 * used), and gives each waiting ticket its own estimate:
 *
 *   wait = (remaining time of everyone being served now
 *           + people waiting ahead of me x avg service minutes)
 *          / active terminals
 *
 * "Today" is CURDATE(); the MySQL session is pinned to Manila time
 * (config/mysql.js), same as staffQueueRoutes.js. "Ahead" uses the call-next
 * order: priority first, then queue_sequence.
 */
const crypto = require("crypto");
const pool = require("../config/mysql");

const RECENT_DAYS = 14;
// Durations outside this window are test clicks (too short) or
// forgotten/abandoned tickets (too long), not real visits.
const MIN_VISIT_MINUTES = 1;
const MAX_VISIT_MINUTES = 240;
// Fewer valid visits than this is too little data to trust an average.
const MIN_SAMPLE_SIZE = 3;
// The average used for estimates never goes below this.
const MIN_SERVICE_MINUTES = 1;
// Used only when a department has no history and no est_time configured.
const DEFAULT_SERVICE_MINUTES = 5;

function toMinutes(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

// Pure formula, kept separate so it can be tested without a database.
function estimateWaitMinutes({
  waitingAhead,
  avgServiceMinutes,
  activeStaffCount,
  servingRemainingMinutes = 0,
}) {
  const ahead = Math.max(0, Math.floor(Number(waitingAhead) || 0));
  const perPatient = toMinutes(avgServiceMinutes);
  const lanes = Math.max(1, Math.floor(Number(activeStaffCount) || 0));
  const remaining = toMinutes(servingRemainingMinutes);

  const minutes = (remaining + ahead * perPatient) / lanes;
  return Number.isFinite(minutes) ? Math.max(0, Math.round(minutes)) : 0;
}

// Pure fallback chain: today -> recent -> est_time -> default.
// A level is only used with at least MIN_SAMPLE_SIZE valid visits.
function pickServiceMinutes({ today, recent, estTime }) {
  const trusted = (sample) =>
    Number(sample?.count) >= MIN_SAMPLE_SIZE && toMinutes(sample?.minutes) > 0;

  let choice = { minutes: DEFAULT_SERVICE_MINUTES, source: "default" };
  if (trusted(today)) choice = { minutes: toMinutes(today.minutes), source: "today" };
  else if (trusted(recent)) choice = { minutes: toMinutes(recent.minutes), source: "recent" };
  else if (toMinutes(estTime)) choice = { minutes: toMinutes(estTime), source: "est_time" };

  return { ...choice, minutes: Math.max(MIN_SERVICE_MINUTES, choice.minutes) };
}

async function getAverageServiceMinutes(departmentId, estTime) {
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
     WHERE ${baseWhere} AND completed_at >= DATE_SUB(CURDATE(), INTERVAL ${RECENT_DAYS} DAY)`,
    [departmentId]
  );

  return pickServiceMinutes({ today, recent, estTime });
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

  const service = await getAverageServiceMinutes(departmentId, department.est_time);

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
    `SELECT status, TIMESTAMPDIFF(SECOND, service_began_at, NOW()) / 60 AS elapsed
     FROM queue_ticket
     WHERE department_id = ? AND DATE(issued_at) = CURDATE() AND status IN ('called', 'serving')`,
    [departmentId]
  );
  const servingRemainingMinutes = inService.reduce((total, row) => {
    const elapsed = row.status === "serving" ? toMinutes(row.elapsed) : 0;
    return total + Math.max(0, service.minutes - elapsed);
  }, 0);

  const snapshot = {
    department_id: department.department_id,
    department: department.name,
    prefix: department.prefix,
    est_time: department.est_time,
    queue_length: Number(counts?.queue_length) || 0,
    priority_count: Number(counts?.priority_count) || 0,
    active_staff_count: Number(staff?.active_staff_count) || 0,
    avg_service_minutes: Number(service.minutes.toFixed(2)),
    avg_service_source: service.source,
    avg_waiting_minutes: Number(toMinutes(waits?.minutes).toFixed(2)),
    serving_count: inService.length,
    serving_remaining_minutes: Number(servingRemainingMinutes.toFixed(2)),
  };

  // Department-level figure: what a new, non-priority ticket would wait now.
  snapshot.predicted_waiting_time = estimateWaitMinutes({
    waitingAhead: snapshot.queue_length,
    avgServiceMinutes: snapshot.avg_service_minutes,
    activeStaffCount: snapshot.active_staff_count,
    servingRemainingMinutes: snapshot.serving_remaining_minutes,
  });

  return snapshot;
}

// Estimate for one ticket. Returns 0 once the ticket is no longer waiting.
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
    return { estimatedWaitMinutes: 0, waitingAhead: 0, snapshot };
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

  return {
    waitingAhead,
    estimatedWaitMinutes: estimateWaitMinutes({
      waitingAhead,
      avgServiceMinutes: snapshot.avg_service_minutes,
      activeStaffCount: snapshot.active_staff_count,
      servingRemainingMinutes: snapshot.serving_remaining_minutes,
    }),
    snapshot,
  };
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

async function savePrediction(snapshot) {
  const values = [
    snapshot.queue_length,
    snapshot.priority_count,
    snapshot.active_staff_count,
    snapshot.avg_service_minutes,
    snapshot.avg_waiting_minutes,
    snapshot.predicted_waiting_time,
  ];

  const [updated] = await pool.query(
    `UPDATE ai_queue_prediction SET
       queue_length = ?, priority_count = ?, active_staff_count = ?,
       avg_service_minutes = ?, avg_waiting_minutes = ?, predicted_waiting_time = ?,
       updated_at = NOW()
     WHERE department_id = ? AND prediction_date = CURDATE()`,
    [...values, snapshot.department_id]
  );
  if (updated.affectedRows > 0) return;

  const columns = `department_id, prediction_date, queue_length, priority_count,
    active_staff_count, avg_service_minutes, avg_waiting_minutes,
    predicted_waiting_time, generated_at, updated_at`;
  const params = [snapshot.department_id, ...values];
  const idColumn = await getPredictionIdColumn();

  if (/auto_increment/i.test(idColumn.extra || "")) {
    await pool.query(
      `INSERT INTO ai_queue_prediction (${columns})
       VALUES (?, CURDATE(), ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      params
    );
  } else if (/char|text/i.test(idColumn.type || "")) {
    const id = crypto.randomUUID().slice(0, Number(idColumn.maxLength) || 36);
    await pool.query(
      `INSERT INTO ai_queue_prediction (prediction_id, ${columns})
       VALUES (?, ?, CURDATE(), ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [id, ...params]
    );
  } else {
    await pool.query(
      `INSERT INTO ai_queue_prediction (prediction_id, ${columns})
       SELECT COALESCE(MAX(prediction_id), 0) + 1, ?, CURDATE(), ?, ?, ?, ?, ?, ?, NOW(), NOW()
       FROM ai_queue_prediction`,
      params
    );
  }
}

async function recalculateDepartment(departmentId) {
  const snapshot = await getDepartmentSnapshot(departmentId);
  if (snapshot) await savePrediction(snapshot);
  return snapshot;
}

// One recalculation per department at a time; bursts (e.g. a reset of 30
// tickets) collapse into one extra run.
const running = new Map();

function scheduleRecalculation(departmentId) {
  if (!departmentId) return Promise.resolve();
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

module.exports = {
  estimateWaitMinutes,
  pickServiceMinutes,
  getDepartmentSnapshot,
  estimateForTicket,
  recalculateDepartment,
  scheduleRecalculation,
};
