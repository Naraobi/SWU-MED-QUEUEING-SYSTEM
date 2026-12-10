const pool = require("../config/mysql");
const { db } = require("../config/firebase");
const { scheduleRecalculation } = require("./waitTimeEstimator");

// Wait-time prediction now runs in this backend (services/waitTimeEstimator.js).
// N8N_QUEUE_PREDICTION_WEBHOOK is still accepted so old .env files work, but is ignored.
console.log(
  process.env.N8N_QUEUE_PREDICTION_WEBHOOK
    ? "[WAIT ESTIMATOR] n8n is disabled; N8N_QUEUE_PREDICTION_WEBHOOK is set but ignored."
    : "[WAIT ESTIMATOR] n8n is disabled; wait times are calculated by the backend."
);

// ============================================================
// SYNC QUEUE TICKET TO FIREBASE
// ============================================================

async function syncQueueTicketToFirebase(queueId) {
  if (!queueId) {
    throw new Error(
      "Queue ID is required for Firebase synchronization."
    );
  }

  const [rows] = await pool.query(
    `
    SELECT
      qt.queue_id,
      qt.department_id,
      qt.transaction_id,
      qt.queue_number,
      qt.queue_sequence,
      qt.issued_at,
      qt.called_at,
      qt.service_began_at,
      qt.completed_at,
      qt.status,
      qt.is_priority,

      p.patient_number,

      d.name AS department,
      d.prefix,
      d.kiosk_id

    FROM queue_ticket qt

    INNER JOIN patient p
      ON qt.transaction_id = p.transaction_id

    INNER JOIN department d
      ON qt.department_id = d.department_id

    WHERE qt.queue_id = ?

    LIMIT 1
    `,
    [queueId]
  );

  if (rows.length === 0) {
    throw new Error(
      "Queue ticket not found while synchronizing with Firebase."
    );
  }

  const queue = rows[0];

  await db
    .collection("queue_tickets")
    .doc(queue.queue_id)
    .set(
      {
        queue_id: queue.queue_id,
        department_id: queue.department_id,
        transaction_id: queue.transaction_id,
        queue_number: queue.queue_number,
        queue_sequence: Number(queue.queue_sequence),

        issued_at: queue.issued_at || null,
        called_at: queue.called_at || null,
        service_began_at: queue.service_began_at || null,
        completed_at: queue.completed_at || null,

        status: queue.status,

        is_priority: Boolean(queue.is_priority),

        patient_number: queue.patient_number,

        department: queue.department,

        prefix: queue.prefix,

        kiosk_id: queue.kiosk_id,

        firebase_synced_at: new Date(),
      },
      {
        merge: true,
      }
    );

  console.log(
    `Firebase queue sync successful: ${queue.queue_number}`
  );

  return queue;
}

// ============================================================
// RECALCULATE WAIT-TIME PREDICTION
// ============================================================
//
// Called after every queue change (created, called, started, completed,
// skipped, reset), after the change is committed. Never throws: a failed
// estimate must not break the queue action.

async function triggerQueuePrediction(eventType, queueId) {
  try {
    if (!queueId) return { success: false, event: eventType };

    const [rows] = await pool.query(
      "SELECT department_id FROM queue_ticket WHERE queue_id = ? LIMIT 1",
      [queueId]
    );

    if (rows.length === 0) return { success: false, event: eventType };

    await scheduleRecalculation(rows[0].department_id);

    return { success: true, event: eventType, queue_id: queueId };
  } catch (error) {
    console.error("[WAIT ESTIMATOR] Trigger failed", {
      event: eventType,
      queue_id: queueId,
      error: error.message,
    });

    return { success: false, event: eventType, queue_id: queueId, error: error.message };
  }
}

// ============================================================
// EXPORT SERVICES
// ============================================================

module.exports = {
  syncQueueTicketToFirebase,
  triggerQueuePrediction,
};