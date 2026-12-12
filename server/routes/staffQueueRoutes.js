const express = require("express");
const router = express.Router();
const pool = require("../config/mysql");

const {
  syncQueueTicketToFirebase,
  triggerQueuePrediction,
} = require("../services/queueTicketService");

const {
  authenticateRequest,
  authorizeRoles,
} = require("../middleware/authMiddleware");

const {
  emitQueueUpdated,
} = require("../services/socketService");

const {
  updateDepartmentQueue,
} = require("../services/realtimeDatabaseService");

const {
  recordAudit,
} = require("../services/auditLogService");

const {
  auditActorFromRequest,
} = require("../middleware/auditLogger");

let notificationReadTableReady = false;
async function ensureNotificationReadTable() {
  if (notificationReadTableReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS staff_notification_reads (
      user_id VARCHAR(100) NOT NULL,
      notification_id VARCHAR(190) NOT NULL,
      read_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, notification_id),
      INDEX idx_notification_reads_at (read_at)
    )
  `);
  notificationReadTableReady = true;
}

async function getNotificationDepartment(req, res, requestedPrefix = null) {
  const role = String(req.user?.role || "").trim().toLowerCase();
  if (!requestedPrefix && role === "superadmin" && !req.user?.department_id) {
    res.status(400).json({ success: false, message: "A department prefix is required." });
    return null;
  }
  const [rows] = requestedPrefix
    ? await pool.query("SELECT department_id, prefix FROM department WHERE prefix = ? LIMIT 1", [requestedPrefix])
    : await pool.query("SELECT department_id, prefix FROM department WHERE department_id = ? LIMIT 1", [req.user?.department_id]);
  const department = rows[0];
  if (!department) {
    res.status(404).json({ success: false, message: "Department not found." });
    return null;
  }
  if (role !== "superadmin" && String(department.department_id) !== String(req.user?.department_id || "")) {
    res.status(403).json({ success: false, message: "You may access notifications only in your department." });
    return null;
  }
  return department;
}

async function authorizeQueueScope(req, res, next) {
  try {
    const role = String(req.user?.role || "").trim().toLowerCase();
    if (role === "superadmin") return next();

    let departmentId = null;
    if (req.params.departmentPrefix) {
      const [rows] = await pool.query(
        "SELECT department_id FROM department WHERE prefix = ? LIMIT 1",
        [req.params.departmentPrefix]
      );
      departmentId = rows[0]?.department_id || null;
    } else if (req.params.departmentId) {
      departmentId = req.params.departmentId;
    }

    if (departmentId && String(departmentId) !== String(req.user?.department_id || "")) {
      return res.status(403).json({ success: false, message: "You may access queue data only in your department." });
    }

    const terminalId = req.body?.terminalId || req.query?.terminalId;
    if (terminalId) {
      const [counters] = await pool.query(
        "SELECT counter_id, department_id, assigned_staff_id FROM counter WHERE counter_id = ? LIMIT 1",
        [terminalId]
      );
      const counter = counters[0];
      if (!counter || (departmentId && String(counter.department_id) !== String(departmentId))) {
        return res.status(403).json({ success: false, message: "The selected terminal is outside your department." });
      }
      if (role === "staff" && String(counter.assigned_staff_id || "") !== String(req.user.user_id || "")) {
        return res.status(403).json({ success: false, message: "You may operate only your assigned terminal." });
      }
    }

    if ((req.params.departmentPrefix || req.params.departmentId) && !departmentId) {
      return res.status(404).json({ success: false, message: "Department not found." });
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

// All staff queue reads and mutations require a verified application user.
// The scope middleware binds department and terminal IDs to that user.
router.use(
  authenticateRequest,
  authorizeRoles("staff", "admin", "superadmin"),
  authorizeQueueScope
);

// ============================================================
// HELPER: SYNC QUEUE TICKET TO FIREBASE
// ============================================================
async function getQueueState(
  departmentPrefix,
  { start, end, terminalId } = {}
) {
  // Live panels (waiting list + currently serving) always
  // reflect today, regardless of the reporting date filter.
  const [waitingQueue] = await pool.query(
    `
    SELECT
      qt.queue_id,
      qt.queue_number,
      qt.queue_sequence,
      qt.status,
      qt.issued_at,
      qt.called_at,
      qt.service_began_at,
      qt.completed_at,
      qt.is_priority,

      p.transaction_id,
      p.patient_number,

      d.department_id,
      d.name AS department,
      d.prefix

    FROM queue_ticket qt

    INNER JOIN patient p
      ON qt.transaction_id = p.transaction_id

    INNER JOIN department d
      ON qt.department_id = d.department_id

    WHERE d.prefix = ?
      AND DATE(qt.issued_at) = CURDATE()
      AND qt.status = 'waiting'

    ORDER BY
      qt.is_priority DESC,
      qt.queue_sequence ASC
    `,
    [departmentPrefix]
  );

  // Each physical terminal serves at most one patient at a time, but
  // several terminals in the same department can be serving different
  // patients simultaneously. When a terminalId is supplied, scope the
  // "currently serving" lookup to that specific counter so one
  // terminal's dashboard never shows (or blocks on) another terminal's
  // active patient. Callers that don't know about terminals yet
  // (e.g. Admin's department-wide view) omit terminalId and keep the
  // old department-wide "most recently called" behavior.
  const currentTerminalCondition = terminalId
    ? "AND qt.counter_id = ?"
    : ""

  const currentParams = terminalId
    ? [departmentPrefix, terminalId]
    : [departmentPrefix]

  const [currentRows] = await pool.query(
    `
    SELECT
      qt.queue_id,
      qt.queue_number,
      qt.queue_sequence,
      qt.status,
      qt.issued_at,
      qt.called_at,
      qt.service_began_at,
      qt.completed_at,
      qt.is_priority,
      qt.counter_id,
      c.counter_number,

      p.transaction_id,
      p.patient_number,

      d.department_id,
      d.name AS department,
      d.prefix

    FROM queue_ticket qt

    INNER JOIN patient p
      ON qt.transaction_id = p.transaction_id

    INNER JOIN department d
      ON qt.department_id = d.department_id

    LEFT JOIN counter c
      ON qt.counter_id = c.counter_id

    WHERE d.prefix = ?
      AND DATE(qt.issued_at) = CURDATE()
      AND qt.status IN ('called', 'serving')
      ${currentTerminalCondition}

    ORDER BY qt.called_at DESC

    LIMIT 1
    `,
    currentParams
  );

  const currentlyServing =
    currentRows.length > 0
      ? {
          ...currentRows[0],

          secondsElapsed:
            currentRows[0].service_began_at
              ? Math.max(
                  0,
                  Math.floor(
                    (
                      Date.now() -
                      new Date(
                        currentRows[0]
                          .service_began_at
                      ).getTime()
                    ) / 1000
                  )
                )
              : 0,
        }
      : null;

  // Every terminal in the department that currently has a called/serving
  // patient, not just one. Admin's Queue Management needs this to show
  // ALL terminals' current patients at once instead of a single
  // ambiguous "currently serving" value that only reflects whichever
  // terminal called most recently.
  const [activeTicketRows] = await pool.query(
    `
    SELECT
      qt.queue_id,
      qt.queue_number,
      qt.queue_sequence,
      qt.status,
      qt.issued_at,
      qt.called_at,
      qt.service_began_at,
      qt.completed_at,
      qt.is_priority,
      qt.counter_id,
      c.counter_number,

      p.transaction_id,
      p.patient_number,

      d.department_id,
      d.name AS department,
      d.prefix

    FROM queue_ticket qt

    INNER JOIN patient p
      ON qt.transaction_id = p.transaction_id

    INNER JOIN department d
      ON qt.department_id = d.department_id

    LEFT JOIN counter c
      ON qt.counter_id = c.counter_id

    WHERE d.prefix = ?
      AND DATE(qt.issued_at) = CURDATE()
      AND qt.status IN ('called', 'serving')

    ORDER BY qt.counter_id ASC, qt.called_at DESC
    `,
    [departmentPrefix]
  )

  const activeTickets = activeTicketRows.map((row) => ({
    ...row,

    secondsElapsed: row.service_began_at
      ? Math.max(
          0,
          Math.floor(
            (Date.now() - new Date(row.service_began_at).getTime()) / 1000
          )
        )
      : 0,
  }))

  // Reporting stats (the stat cards / donut chart) respect the
  // requested date range. Defaults to today when none is given,
  // reusing the same range-condition pattern as /history below.
  let statsDateCondition =
    "DATE(qt.issued_at) = CURDATE()";

  const statsParams = [
    departmentPrefix,
  ];

  if (start && end) {
    statsDateCondition =
      "DATE(qt.issued_at) BETWEEN ? AND ?";

    statsParams.push(
      start,
      end
    );
  }

  const [statsRows] = await pool.query(
    `
    SELECT

      SUM(
        CASE
          WHEN qt.status = 'waiting'
          THEN 1
          ELSE 0
        END
      ) AS waiting,

      SUM(
        CASE
          WHEN qt.status IN ('called', 'serving')
          THEN 1
          ELSE 0
        END
      ) AS currentlyServing,

      SUM(
        CASE
          WHEN qt.status = 'completed'
          THEN 1
          ELSE 0
        END
      ) AS completed,

      SUM(
        CASE
          WHEN qt.status = 'cancelled'
          THEN 1
          ELSE 0
        END
      ) AS skipped,

      AVG(
        CASE
          WHEN qt.status = 'completed'
            AND qt.service_began_at IS NOT NULL
            AND qt.completed_at IS NOT NULL
          THEN TIMESTAMPDIFF(SECOND, qt.service_began_at, qt.completed_at) / 60
          ELSE NULL
        END
      ) AS averageServiceMinutes

    FROM queue_ticket qt

    INNER JOIN department d
      ON qt.department_id = d.department_id

    WHERE d.prefix = ?
      AND ${statsDateCondition}
    `,
    statsParams
  );

  const stats = {
    waiting: Number(
      statsRows[0]?.waiting || 0
    ),

    currentlyServing: Number(
      statsRows[0]?.currentlyServing || 0
    ),

    completed: Number(
      statsRows[0]?.completed || 0
    ),

    skipped: Number(
      statsRows[0]?.skipped || 0
    ),

    averageServiceMinutes: Number(
      statsRows[0]?.averageServiceMinutes || 0
    ),
  };

  return {
    waitingQueue,
    currentlyServing,
    activeTickets,
    stats,
  };
}

// ============================================================
// GET QUEUE STATE
// GET /api/staff-queue/state/:departmentPrefix
// ============================================================

const ISO_DATE_PATTERN =
  /^\d{4}-\d{2}-\d{2}$/;

router.get(
  "/state/:departmentPrefix",
  async (req, res) => {
    try {
      const {
        departmentPrefix,
      } = req.params;

      if (!departmentPrefix) {
        return res.status(400).json({
          success: false,
          message:
            "Department prefix is required.",
        });
      }

      const {
        start,
        end,
        terminalId,
      } = req.query;

      const hasValidRange =
        ISO_DATE_PATTERN.test(start || "") &&
        ISO_DATE_PATTERN.test(end || "");

      const state =
        await getQueueState(
          departmentPrefix,
          {
            ...(hasValidRange ? { start, end } : {}),
            terminalId: terminalId || undefined,
          }
        );

      res.json({
        success: true,
        ...state,
      });
    } catch (error) {
      console.error(
        "GET queue state error:",
        error
      );

      res.status(500).json({
        success: false,
        message:
          "Failed to retrieve queue state.",
        error: error.message,
      });
    }
  }
);

// ============================================================
// GET NOTIFICATIONS
// GET /api/staff-queue/notifications/:departmentPrefix
// ============================================================
//
// IMPORTANT:
//
// Your React application is currently requesting:
//
// /api/staff-queue/notifications/PD
//
// This endpoint prevents the 404.
//
// Build the Reports activity feed from persisted queue events. This keeps
// the existing report UI useful without requiring a separate notification
// table; the queue issue and completion timestamps are the durable events
// currently available in the schema.
//
// ============================================================

router.get(
  "/notifications/:departmentPrefix",
  async (req, res) => {
    try {
      const department = await getNotificationDepartment(req, res, req.params.departmentPrefix);
      if (!department) return;
      await ensureNotificationReadTable();

      const [rows] = await pool.query(
        `
        SELECT activity.id, activity.title, activity.message,
               activity.activity_at AS activityAt,
               (notification_read.notification_id IS NOT NULL) AS isRead
        FROM (
          SELECT
            CONCAT('issued-', qt.queue_id) AS id,
            'Queue ticket issued' AS title,
            CONCAT('Ticket ', qt.queue_number) AS message,
            qt.issued_at AS activity_at
          FROM queue_ticket qt
          INNER JOIN department d ON d.department_id = qt.department_id
          WHERE d.prefix = ? AND qt.issued_at IS NOT NULL

          UNION ALL

          SELECT
            CONCAT('completed-', qt.queue_id) AS id,
            'Queue ticket completed' AS title,
            CONCAT('Ticket ', qt.queue_number) AS message,
            qt.completed_at AS activity_at
          FROM queue_ticket qt
          INNER JOIN department d ON d.department_id = qt.department_id
          WHERE d.prefix = ? AND qt.completed_at IS NOT NULL
        ) AS activity
        LEFT JOIN staff_notification_reads notification_read
          ON notification_read.notification_id = activity.id
         AND notification_read.user_id = ?
        ORDER BY activity.activity_at DESC
        LIMIT 100
        `,
        [department.prefix, department.prefix, req.user.user_id]
      );

      return res.json({
        success: true,
        data: rows.map((row) => ({
          id: row.id,
          title: row.title,
          message: row.message,
          time: row.activityAt,
          type: "queue",
          category: String(row.title).toLowerCase().includes("completed") ? "completed" : "notice",
          read: Boolean(row.isRead),
          unread: !Boolean(row.isRead),
        })),
      });
    } catch (error) {
      console.error(
        "GET notifications error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to retrieve notifications.",
        error: error.message,
      });
    }
  }
);

router.put("/notifications/:departmentPrefix/:notificationId/read", async (req, res) => {
  try {
    const department = await getNotificationDepartment(req, res, req.params.departmentPrefix);
    if (!department) return;
    await ensureNotificationReadTable();
    const { notificationId } = req.params;

    const [matches] = await pool.query(
      `
      SELECT activity.id
      FROM (
        SELECT CONCAT('issued-', qt.queue_id) AS id
        FROM queue_ticket qt
        INNER JOIN department d ON d.department_id = qt.department_id
        WHERE d.department_id = ? AND qt.issued_at IS NOT NULL
        UNION ALL
        SELECT CONCAT('completed-', qt.queue_id) AS id
        FROM queue_ticket qt
        INNER JOIN department d ON d.department_id = qt.department_id
        WHERE d.department_id = ? AND qt.completed_at IS NOT NULL
      ) AS activity
      WHERE activity.id = ?
      LIMIT 1
      `,
      [department.department_id, department.department_id, notificationId]
    );
    if (!matches.length) {
      return res.status(404).json({ success: false, message: "Notification not found." });
    }

    await pool.query(
      `INSERT INTO staff_notification_reads (user_id, notification_id, read_at)
       VALUES (?, ?, CURRENT_TIMESTAMP)
       ON DUPLICATE KEY UPDATE read_at = CURRENT_TIMESTAMP`,
      [req.user.user_id, notificationId]
    );
    return res.json({ success: true, data: { id: notificationId, read: true, unread: false } });
  } catch (error) {
    console.error("MARK NOTIFICATION READ ERROR:", error);
    return res.status(500).json({ success: false, message: "Failed to mark notification as read." });
  }
});

router.put("/notifications/read-all", async (req, res) => {
  try {
    const department = await getNotificationDepartment(req, res, req.body?.departmentPrefix || null);
    if (!department) return;
    await ensureNotificationReadTable();
    const [rows] = await pool.query(
      `
      SELECT activity.id
      FROM (
        SELECT CONCAT('issued-', qt.queue_id) AS id, qt.issued_at AS activity_at
        FROM queue_ticket qt
        INNER JOIN department d ON d.department_id = qt.department_id
        WHERE d.department_id = ? AND qt.issued_at IS NOT NULL
        UNION ALL
        SELECT CONCAT('completed-', qt.queue_id) AS id, qt.completed_at AS activity_at
        FROM queue_ticket qt
        INNER JOIN department d ON d.department_id = qt.department_id
        WHERE d.department_id = ? AND qt.completed_at IS NOT NULL
      ) AS activity
      ORDER BY activity.activity_at DESC
      LIMIT 100
      `,
      [department.department_id, department.department_id]
    );

    if (rows.length) {
      const placeholders = rows.map(() => "(?, ?, CURRENT_TIMESTAMP)").join(", ");
      const params = rows.flatMap((row) => [req.user.user_id, row.id]);
      await pool.query(
        `INSERT INTO staff_notification_reads (user_id, notification_id, read_at)
         VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE read_at = CURRENT_TIMESTAMP`,
        params
      );
    }
    return res.json({ success: true, data: { updated: rows.length } });
  } catch (error) {
    console.error("MARK ALL NOTIFICATIONS READ ERROR:", error);
    return res.status(500).json({ success: false, message: "Failed to mark notifications as read." });
  }
});

// ============================================================
// CALL NEXT PATIENT
// POST /api/staff-queue/call-next/:departmentPrefix
// ============================================================

router.post(
  "/call-next/:departmentPrefix",
  async (req, res) => {
    const connection =
      await pool.getConnection();

    try {
      const {
        departmentPrefix,
      } = req.params;

      // Which physical terminal/counter is calling this patient. This is
      // REQUIRED (not optional): without it, the "already active" guard
      // below would have to fall back to a department-wide check, which
      // is exactly what let one terminal's call get silently blocked (or
      // worse, let it act on) another terminal's patient. Every terminal
      // in a department can serve a different patient simultaneously, so
      // "active" is only ever meaningful per-terminal.
      const { terminalId, queueId } = req.body || {};

      if (!terminalId) {
        // No transaction has started yet — nothing to roll back, just
        // release the connection back to the pool.
        connection.release();

        return res.status(400).json({
          success: false,
          message: "Terminal ID is required to call a patient.",
        });
      }

      await connection.beginTransaction();

      // A call queued by an offline terminal may be retried after the server
      // committed the first request but its response was lost. Treat the same
      // ticket/terminal pair as already applied instead of returning the next
      // patient or blocking the retry behind the active-patient guard.
      if (queueId) {
        const [retriedRows] = await connection.query(
          `
          SELECT qt.queue_id, qt.queue_number, qt.status, qt.counter_id
          FROM queue_ticket qt
          INNER JOIN department d ON d.department_id = qt.department_id
          WHERE qt.queue_id = ? AND d.prefix = ?
          LIMIT 1
          FOR UPDATE
          `,
          [queueId, departmentPrefix]
        );
        const retried = retriedRows[0];
        if (retried && ['called', 'serving'].includes(retried.status) && String(retried.counter_id) === String(terminalId)) {
          await connection.commit();
          return res.json({ success: true, message: 'Patient was already called by this terminal.', currentlyServing: retried });
        }
      }

      const [activeRows] =
        await connection.query(
          `
          SELECT
            qt.queue_id,
            qt.queue_number,
            qt.status

          FROM queue_ticket qt

          INNER JOIN department d
            ON qt.department_id = d.department_id

          WHERE d.prefix = ?
            AND DATE(qt.issued_at) = CURDATE()
            AND qt.status IN ('called', 'serving')
            AND qt.counter_id = ?

          LIMIT 1
          `,
          [departmentPrefix, terminalId]
        );

      if (activeRows.length > 0) {
        await connection.rollback();

        return res.status(400).json({
          success: false,
          message:
            "This terminal already has an active patient.",
          currentlyServing:
            activeRows[0],
        });
      }

      const [nextRows] =
        await connection.query(
          `
          SELECT
            qt.queue_id,
            qt.queue_number,
            qt.queue_sequence,
            qt.status,
            qt.issued_at,
            qt.called_at,
            qt.service_began_at,
            qt.completed_at,
            qt.is_priority,
            qt.counter_id,
            c.counter_number,

            p.transaction_id,
            p.patient_number,

            d.department_id,
            d.name AS department,
            d.prefix

          FROM queue_ticket qt

          INNER JOIN patient p
            ON qt.transaction_id = p.transaction_id

          INNER JOIN department d
            ON qt.department_id = d.department_id

          LEFT JOIN counter c
            ON qt.counter_id = c.counter_id

          WHERE d.prefix = ?
            AND DATE(qt.issued_at) = CURDATE()
            AND qt.status = 'waiting'
            AND (? IS NULL OR qt.queue_id = ?)

          ORDER BY
            qt.is_priority DESC,
            qt.queue_sequence ASC

          LIMIT 1

          FOR UPDATE
          `,
          [departmentPrefix, queueId || null, queueId || null]
        );

      if (nextRows.length === 0) {
        await connection.rollback();

        return res.status(404).json({
          success: false,
          message:
            "No waiting patients.",
        });
      }

      const nextPatient =
        nextRows[0];
await connection.query(
  `
  UPDATE queue_ticket

  SET
    status = 'called',
    called_at = NOW(),
    counter_id = ?

  WHERE queue_id = ?
  `,
  [terminalId || null, nextPatient.queue_id]
);

await connection.commit();

void triggerQueuePrediction(
  "queue_called",
  nextPatient.queue_id
);

      let firebaseSynced = true;
      let firebaseError = null;

      try {
        await syncQueueTicketToFirebase(
          nextPatient.queue_id
        );
      } catch (syncError) {
        firebaseSynced = false;
        firebaseError =
          syncError.message;

        console.error(
          "Firebase call-next sync failed:",
          syncError
        );
      }

      await updateDepartmentQueue(
        departmentPrefix,
        {
          action: "CALL_NEXT",
          queueId: nextPatient.queue_id,
          queueNumber: nextPatient.queue_number,
          status: "called",
        }
      );

      // Notify all connected clients in this department
      // that the queue has changed.
      emitQueueUpdated(
        departmentPrefix,
        {
          action: "CALL_NEXT",
          queueId: nextPatient.queue_id,
          queueNumber: nextPatient.queue_number,
        }
      );

      return res.json({
        success: true,

        message:
          "Next patient called successfully.",

        firebase_synced:
          firebaseSynced,

        ...(firebaseError && {
          firebase_error:
            firebaseError,
        }),

        currentlyServing: {
          ...nextPatient,

          status: "called",

          called_at:
            new Date(),

          service_began_at:
            null,

          secondsElapsed: 0,

          counter_id:
            terminalId || null,
        },
      });
    } catch (error) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error(
          "Rollback error:",
          rollbackError
        );
      }

      console.error(
        "Call next patient error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to call next patient.",
        error:
          error.message,
      });
    } finally {
      connection.release();
    }
  }
);

// ============================================================
// START SERVICE
// POST /api/staff-queue/start-service/:departmentPrefix
// ============================================================

router.post(
  "/start-service/:departmentPrefix",
  async (req, res) => {
    try {
      const {
        departmentPrefix,
      } = req.params;

      const { terminalId } = req.body || {};

      if (!terminalId) {
        return res.status(400).json({
          success: false,
          message: "Terminal ID is required to start service.",
        });
      }

      const [rows] =
        await pool.query(
          `
          SELECT
            qt.queue_id,
            qt.queue_number,
            qt.queue_sequence,
            qt.status,
            qt.issued_at,
            qt.called_at,
            qt.service_began_at,
            qt.completed_at,
            qt.is_priority,
            qt.counter_id,
            c.counter_number,

            p.transaction_id,
            p.patient_number,

            d.department_id,
            d.name AS department,
            d.prefix

          FROM queue_ticket qt

          INNER JOIN patient p
            ON qt.transaction_id = p.transaction_id

          INNER JOIN department d
            ON qt.department_id = d.department_id

          LEFT JOIN counter c
            ON qt.counter_id = c.counter_id

          WHERE d.prefix = ?
            AND DATE(qt.issued_at) = CURDATE()
            AND qt.status = 'called'
            AND qt.counter_id = ?

          ORDER BY qt.called_at DESC

          LIMIT 1
          `,
          [departmentPrefix, terminalId]
        );

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message:
            "No called patient found.",
        });
      }

      const patient =
        rows[0];

      await pool.query(
        `
        UPDATE queue_ticket

        SET
          status = 'serving',
          service_began_at = NOW()

        WHERE queue_id = ?
        `,
        [patient.queue_id]
      );
      void triggerQueuePrediction(
  "service_started",
  patient.queue_id
);

      const [updatedRows] =
        await pool.query(
          `
          SELECT
            qt.queue_id,
            qt.queue_number,
            qt.queue_sequence,
            qt.status,
            qt.issued_at,
            qt.called_at,
            qt.service_began_at,
            qt.completed_at,
            qt.is_priority,
            qt.counter_id,
            c.counter_number,

            p.transaction_id,
            p.patient_number,

            d.department_id,
            d.name AS department,
            d.prefix

          FROM queue_ticket qt

          INNER JOIN patient p
            ON qt.transaction_id = p.transaction_id

          INNER JOIN department d
            ON qt.department_id = d.department_id

          LEFT JOIN counter c
            ON qt.counter_id = c.counter_id

          WHERE qt.queue_id = ?

          LIMIT 1
          `,
          [patient.queue_id]
        );

      const updatedPatient =
        updatedRows[0];

      let firebaseSynced = true;
      let firebaseError = null;

            try {
        await syncQueueTicketToFirebase(
          patient.queue_id
        );
      } catch (syncError) {
        firebaseSynced = false;
        firebaseError =
          syncError.message;

        console.error(
          "Firebase start-service sync failed:",
          syncError
        );
      }

      await updateDepartmentQueue(
      departmentPrefix,
      {
        action: "START_SERVICE",
        queueId: updatedPatient.queue_id,
        queueNumber: updatedPatient.queue_number,
        status: "serving",
      }
      );
      
      // Notify all connected clients in this department
      // that the patient has started service.
      emitQueueUpdated(
        departmentPrefix,
        {
          action: "START_SERVICE",
          queueId: updatedPatient.queue_id,
          queueNumber: updatedPatient.queue_number,
        }
      );

      return res.json({
        success: true,

        message:
          "Service started successfully.",

        firebase_synced:
          firebaseSynced,

        ...(firebaseError && {
          firebase_error:
            firebaseError,
        }),

        currentlyServing: {
          ...updatedPatient,
          secondsElapsed: 0,
        },
      });
    } catch (error) {
      console.error(
        "Start service error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to start service.",
        error:
          error.message,
      });
    }
  }
);

// ============================================================
// MARK PATIENT ARRIVED
// POST /api/staff-queue/arrived/:departmentPrefix
// ============================================================

router.post(
  "/arrived/:departmentPrefix",
  async (req, res) => {
    try {
      const {
        departmentPrefix,
      } = req.params;

      const { terminalId } = req.body || {};

      if (!terminalId) {
        return res.status(400).json({
          success: false,
          message: "Terminal ID is required to confirm arrival.",
        });
      }

      const [rows] =
        await pool.query(
          `
          SELECT
            qt.queue_id,
            qt.queue_number,
            qt.status

          FROM queue_ticket qt

          INNER JOIN department d
            ON qt.department_id = d.department_id

          WHERE d.prefix = ?
            AND DATE(qt.issued_at) = CURDATE()
            AND qt.status = 'called'
            AND qt.counter_id = ?

          ORDER BY qt.called_at DESC

          LIMIT 1
          `,
          [departmentPrefix, terminalId]
        );

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message:
            "No called patient found.",
        });
      }

      return res.json({
        success: true,

        message:
          "Patient arrival confirmed.",

        currentlyServing:
          rows[0],
      });
    } catch (error) {
      console.error(
        "Mark arrived error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to confirm patient arrival.",
        error:
          error.message,
      });
    }
  }
);

// ============================================================
// RECALL CURRENT PATIENT
// POST /api/staff-queue/recall/:departmentPrefix
// ============================================================

router.post(
  "/recall/:departmentPrefix",
  async (req, res) => {
    try {
      const {
        departmentPrefix,
      } = req.params;

      const { terminalId } = req.body || {};

      if (!terminalId) {
        return res.status(400).json({
          success: false,
          message: "Terminal ID is required to recall a patient.",
        });
      }

      const [rows] =
        await pool.query(
          `
          SELECT
            qt.queue_id,
            qt.queue_number,
            qt.queue_sequence,
            qt.status,
            qt.issued_at,
            qt.called_at,
            qt.service_began_at,
            qt.completed_at,
            qt.is_priority,
            qt.counter_id,
            c.counter_number,

            p.transaction_id,
            p.patient_number,

            d.department_id,
            d.name AS department,
            d.prefix

          FROM queue_ticket qt

          INNER JOIN patient p
            ON qt.transaction_id = p.transaction_id

          INNER JOIN department d
            ON qt.department_id = d.department_id

          LEFT JOIN counter c
            ON qt.counter_id = c.counter_id

          WHERE d.prefix = ?
            AND DATE(qt.issued_at) = CURDATE()
            AND qt.status IN ('called', 'serving')
            AND qt.counter_id = ?

          ORDER BY qt.called_at DESC

          LIMIT 1
          `,
          [departmentPrefix, terminalId]
        );

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message:
            "No active patient to recall.",
        });
      }

      const current = rows[0];

      // Mark as recalled now so TV/staff UIs can re-announce the same ticket
      // (do not change queue position/status/order; only refresh call timestamp).
      await pool.query(
        `UPDATE queue_ticket SET called_at = NOW() WHERE queue_id = ?`,
        [current.queue_id]
      );

      try {
        await syncQueueTicketToFirebase(current.queue_id);
      } catch (syncError) {
        console.error("Firebase recall sync failed:", syncError);
      }

      const [updatedRows] = await pool.query(
        `
        SELECT
          qt.queue_id,
          qt.queue_number,
          qt.queue_sequence,
          qt.status,
          qt.issued_at,
          qt.called_at,
          qt.service_began_at,
          qt.completed_at,
          qt.is_priority,
          qt.counter_id,
          c.counter_number,

          p.transaction_id,
          p.patient_number,

          d.department_id,
          d.name AS department,
          d.prefix

        FROM queue_ticket qt

        INNER JOIN patient p
          ON qt.transaction_id = p.transaction_id

        INNER JOIN department d
          ON qt.department_id = d.department_id

        LEFT JOIN counter c
          ON qt.counter_id = c.counter_id

        WHERE qt.queue_id = ?
        LIMIT 1
        `,
        [current.queue_id]
      );

      const updatedCurrent = updatedRows[0] || current;

      const secondsElapsed =
        updatedCurrent.service_began_at
          ? Math.max(
              0,
              Math.floor(
                (Date.now() - new Date(updatedCurrent.service_began_at).getTime()) / 1000
              )
            )
          : 0;

      emitQueueUpdated(departmentPrefix, {
        action: "RECALL",
        queueId: updatedCurrent.queue_id,
        queueNumber: updatedCurrent.queue_number,
      });

      return res.json({
        success: true,

        message: "Patient recalled successfully.",

        currentlyServing: {
          ...updatedCurrent,
          secondsElapsed,
        },
      });
    } catch (error) {
      console.error(
        "Recall patient error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to recall patient.",
        error:
          error.message,
      });
    }
  }
);

// ============================================================
// COMPLETE CURRENT PATIENT
// POST /api/staff-queue/complete/:departmentPrefix
// ============================================================

router.post(
  "/complete/:departmentPrefix",
  async (req, res) => {
    try {
      const {
        departmentPrefix,
      } = req.params;

      const { terminalId } = req.body || {};

      if (!terminalId) {
        return res.status(400).json({
          success: false,
          message: "Terminal ID is required to complete a patient.",
        });
      }

      const [rows] =
        await pool.query(
          `
          SELECT
            qt.queue_id,
            qt.queue_number,
            qt.status,
            qt.service_began_at,
            d.department_id

          FROM queue_ticket qt

          INNER JOIN department d
            ON qt.department_id = d.department_id

          WHERE d.prefix = ?
            AND DATE(qt.issued_at) = CURDATE()
            AND qt.status = 'serving'
            AND qt.counter_id = ?

          ORDER BY qt.service_began_at DESC

          LIMIT 1
          `,
          [departmentPrefix, terminalId]
        );

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message:
            "No serving patient found.",
        });
      }

      const queueId =
        rows[0].queue_id;

      await pool.query(
        `
        UPDATE queue_ticket

        SET
          status = 'completed',
          completed_at = NOW()

        WHERE queue_id = ?
        `,
        [queueId]
      );
      void triggerQueuePrediction(
  "queue_completed",
  queueId
);

      let firebaseSynced = true;
      let firebaseError = null;

      try {
        await syncQueueTicketToFirebase(
          queueId
        );
      } catch (syncError) {
        firebaseSynced = false;
        firebaseError =
          syncError.message;

        console.error(
          "Firebase complete sync failed:",
          syncError
        );
      }

await updateDepartmentQueue(
  departmentPrefix,
  {
    action: "COMPLETE",
    queueId,
    queueNumber: rows[0].queue_number,
    status: "completed",
  }
);

console.log("EMITTING COMPLETE WEBSOCKET EVENT:", {
  departmentPrefix,
  queueId,
  queueNumber: rows[0].queue_number,
});

      emitQueueUpdated(
        departmentPrefix,
        {
          action: "COMPLETE",
          queueId,
          queueNumber: rows[0].queue_number,
        }
      );

      await recordAudit({
        ...auditActorFromRequest(req),
        action: "completed",
        entityType: "queue",
        entityId: queueId,
        entityName: rows[0].queue_number || null,
        details: `Queue: ${rows[0].queue_number || queueId} | Terminal: ${terminalId}`,
        departmentId: rows[0].department_id || null,
      });

      const [statsRows] =
        await pool.query(
          `
          SELECT

            SUM(
              CASE
                WHEN qt.status = 'waiting'
                THEN 1
                ELSE 0
              END
            ) AS waiting,

            SUM(
              CASE
                WHEN qt.status IN ('called', 'serving')
                THEN 1
                ELSE 0
              END
            ) AS currentlyServing,

            SUM(
              CASE
                WHEN qt.status = 'completed'
                THEN 1
                ELSE 0
              END
            ) AS completed,

            SUM(
              CASE
                WHEN qt.status = 'cancelled'
                THEN 1
                ELSE 0
              END
            ) AS skipped

          FROM queue_ticket qt

          INNER JOIN department d
            ON qt.department_id = d.department_id

          WHERE d.prefix = ?
            AND DATE(qt.issued_at) = CURDATE()
          `,
          [departmentPrefix]
        );

      const stats = {
        waiting:
          Number(
            statsRows[0]?.waiting || 0
          ),

        currentlyServing:
          Number(
            statsRows[0]?.currentlyServing || 0
          ),

        completed:
          Number(
            statsRows[0]?.completed || 0
          ),

        skipped:
          Number(
            statsRows[0]?.skipped || 0
          ),
      };

      return res.json({
        success: true,

        message:
          "Patient completed successfully.",

        firebase_synced:
          firebaseSynced,

        ...(firebaseError && {
          firebase_error:
            firebaseError,
        }),

        currentlyServing:
          null,

        stats,
      });
    } catch (error) {
      console.error(
        "Complete patient error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to complete patient.",
        error:
          error.message,
      });
    }
  }
);

// ============================================================
// CANCEL / SKIP CURRENT PATIENT
// POST /api/staff-queue/cancel/:departmentPrefix
// ============================================================

router.post(
  "/cancel/:departmentPrefix",
  async (req, res) => {
    try {
      const {
        departmentPrefix,
      } = req.params;

      const { terminalId } = req.body || {};

      if (!terminalId) {
        return res.status(400).json({
          success: false,
          message: "Terminal ID is required to skip a patient.",
        });
      }

      const [rows] =
        await pool.query(
          `
          SELECT
            qt.queue_id,
            qt.queue_number,
            qt.status,
            d.department_id

          FROM queue_ticket qt

          INNER JOIN department d
            ON qt.department_id = d.department_id

          WHERE d.prefix = ?
            AND DATE(qt.issued_at) = CURDATE()
            AND qt.status IN ('called', 'serving')
            AND qt.counter_id = ?

          ORDER BY
            COALESCE(
              qt.service_began_at,
              qt.called_at
            ) DESC

          LIMIT 1
          `,
          [departmentPrefix, terminalId]
        );

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message:
            "No active patient found.",
        });
      }

      const queueId =
        rows[0].queue_id;

      await pool.query(
        `
        UPDATE queue_ticket

        SET
          status = 'cancelled'

        WHERE queue_id = ?
        `,
        [queueId]
      );
      void triggerQueuePrediction(
  "queue_skipped",
    queueId
  );
      let firebaseSynced = true;
      let firebaseError = null;

      try {
        await syncQueueTicketToFirebase(
          queueId
        );
      } catch (syncError) {
        firebaseSynced = false;
        firebaseError =
          syncError.message;

        console.error(
          "Firebase cancel sync failed:",
          syncError
        );
      }

      await updateDepartmentQueue(
  departmentPrefix,
  {
    action: "CANCEL",
    queueId,
    queueNumber: rows[0].queue_number,
    status: "cancelled",
  }
);

// Notify all connected clients in this department
// that the patient has been cancelled/skipped.
emitQueueUpdated(
  departmentPrefix,
  {
    action: "CANCEL",
    queueId,
    queueNumber: rows[0].queue_number,
  }
);

      const reason = String(req.body?.reason || "")
        .trim()
        .slice(0, 200);

      await recordAudit({
        ...auditActorFromRequest(req),
        action: "skipped",
        entityType: "queue",
        entityId: queueId,
        entityName: rows[0].queue_number || null,
        details: `Queue: ${rows[0].queue_number || queueId}${
          reason ? ` | Reason: ${reason}` : ""
        } | Terminal: ${terminalId}`,
        departmentId: rows[0].department_id || null,
      });

      const [statsRows] =
        await pool.query(
          `
          SELECT

            SUM(
              CASE
                WHEN qt.status = 'waiting'
                THEN 1
                ELSE 0
              END
            ) AS waiting,

            SUM(
              CASE
                WHEN qt.status IN ('called', 'serving')
                THEN 1
                ELSE 0
              END
            ) AS currentlyServing,

            SUM(
              CASE
                WHEN qt.status = 'completed'
                THEN 1
                ELSE 0
              END
            ) AS completed,

            SUM(
              CASE
                WHEN qt.status = 'cancelled'
                THEN 1
                ELSE 0
              END
            ) AS skipped

          FROM queue_ticket qt

          INNER JOIN department d
            ON qt.department_id = d.department_id

          WHERE d.prefix = ?
            AND DATE(qt.issued_at) = CURDATE()
          `,
          [departmentPrefix]
        );

      const stats = {
        waiting:
          Number(
            statsRows[0]?.waiting || 0
          ),

        currentlyServing:
          Number(
            statsRows[0]?.currentlyServing || 0
          ),

        completed:
          Number(
            statsRows[0]?.completed || 0
          ),

        skipped:
          Number(
            statsRows[0]?.skipped || 0
          ),
      };

      return res.json({
        success: true,

        message:
          "Patient cancelled successfully.",

        firebase_synced:
          firebaseSynced,

        ...(firebaseError && {
          firebase_error:
            firebaseError,
        }),

        currentlyServing:
          null,

        stats,
      });
    } catch (error) {
      console.error(
        "Cancel patient error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to cancel patient.",
        error:
          error.message,
      });
    }
  }
);

// ============================================================
// RESET DEPARTMENT QUEUE
// POST /api/staff-queue/reset/:departmentPrefix
// ============================================================

/*
|--------------------------------------------------------------------------
| RESET A DEPARTMENT'S CURRENT QUEUE
|--------------------------------------------------------------------------
|
| Clears every patient still in TODAY's queue for one department - both
| the waiting list and anything already called or being served at a
| terminal - so a shift change, a system test, or a bad kiosk session
| can start the department over without deleting records.
|
| Affected rows are moved to status 'reset' rather than 'cancelled'.
| They are deliberately NOT counted as skipped: 'cancelled' is the
| Skip action and feeds the skip-rate metric, so reusing it here would
| make a routine reset look like a pile of skipped patients on the
| Reports page. 'reset' falls through every existing status filter,
| which is exactly what we want - the rows drop out of the live queue
| and out of the aggregates, but stay in history.
|
| counter_id is intentionally left intact so history still records which
| terminal a patient occupied. Nothing resolves a terminal by counter_id
| alone (call-next and the state queries all filter on status first), so
| a reset still frees every terminal.
|
*/
router.post(
  "/reset/:departmentPrefix",
  authenticateRequest,
  authorizeRoles("admin", "superadmin"),
  async (req, res) => {
    let connection = null;

    try {
      const prefix = String(req.params.departmentPrefix || "").trim();

      if (!prefix) {
        return res.status(400).json({
          success: false,
          message: "Department prefix is required.",
        });
      }

      // Inside the try so a pool-level failure still returns the JSON
      // envelope the client expects rather than Express's HTML error page.
      connection = await pool.getConnection();

      await connection.beginTransaction();

      // Lock the rows first so a ticket that gets called or started
      // mid-reset can't slip through between the SELECT and the UPDATE.
      const [rows] = await connection.query(
        `
        SELECT
          qt.queue_id,
          qt.status

        FROM queue_ticket qt

        INNER JOIN department d
          ON qt.department_id = d.department_id

        WHERE d.prefix = ?
          AND DATE(qt.issued_at) = CURDATE()
          AND qt.status IN ('waiting', 'called', 'serving')

        FOR UPDATE
        `,
        [prefix]
      );

      if (rows.length === 0) {
        // Nothing queued. Report success rather than 404 so the UI can
        // treat "already empty" as a completed no-op instead of an error.
        await connection.rollback();

        const currentState = await getQueueState(prefix);

        return res.json({
          success: true,
          message: "Queue is already empty.",
          data: {
            clearedWaiting: 0,
            clearedActive: 0,
            totalCleared: 0,
            stats: currentState.stats,
          },
        });
      }

      await connection.query(
        `
        UPDATE queue_ticket

        SET
          status = 'reset'

        WHERE queue_id IN (?)
        `,
        [rows.map((row) => row.queue_id)]
      );

      await connection.commit();

      const clearedWaiting = rows.filter(
        (row) => row.status === "waiting"
      ).length;

      const clearedActive = rows.length - clearedWaiting;

      // Fire-and-forget, same as /complete and /cancel: MySQL is the
      // source of truth and a Firestore hiccup must not fail the reset.
      for (const row of rows) {
        void triggerQueuePrediction("queue_reset", row.queue_id);

        void syncQueueTicketToFirebase(row.queue_id).catch((syncError) => {
          console.error("Firebase queue reset sync failed:", syncError);
        });
      }

      const currentState = await getQueueState(prefix);

      return res.json({
        success: true,
        message: "Queue reset successfully.",
        data: {
          clearedWaiting,
          clearedActive,
          totalCleared: rows.length,
          stats: currentState.stats,
        },
      });
    } catch (error) {
      try {
        await connection?.rollback();
      } catch {
        // Already committed or the connection is gone; the
        // original error below is the one worth reporting.
      }

      console.error("Reset queue error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to reset queue.",
        error: error.message,
      });
    } finally {
      connection?.release();
    }
  }
);

// ============================================================
// QUEUE HISTORY
// GET /api/staff-queue/history/:departmentId
// ============================================================

router.get(
  "/history/:departmentId",
  async (req, res) => {
    try {
      const {
        departmentId,
      } = req.params;

      if (!departmentId) {
        return res.status(400).json({
          success: false,
          message:
            "Department ID is required.",
        });
      }

      const {
        search = "",
        status = "All Status",
        range = "Today",
      } = req.query;

      let dateCondition =
        "DATE(qt.issued_at) = CURDATE()";

      const dateParams = [];

      if (range === "Yesterday") {
        dateCondition =
          "DATE(qt.issued_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)";
      } else if (
        range === "Last 7 Days" ||
        range === "This Week" ||
        range === "week"
      ) {
        dateCondition = `
          qt.issued_at >=
          DATE_SUB(
            CURDATE(),
            INTERVAL 7 DAY
          )
        `;
      } else if (
        range === "Last 30 Days" ||
        range === "This Month" ||
        range === "month"
      ) {
        dateCondition = `
          qt.issued_at >=
          DATE_SUB(
            CURDATE(),
            INTERVAL 30 DAY
          )
        `;
      } else if (
        typeof range === "string" &&
        range.startsWith("custom:")
      ) {
        /*
         * Format: custom:<startISO>|<endISO>
         *
         * "|" is used instead of ":" because ISO timestamps
         * themselves contain colons (e.g. 2026-09-18T00:00:00.000Z),
         * which would otherwise make the value impossible to split
         * apart reliably.
         */
        const [startIso, endIso] =
          range.slice("custom:".length).split("|");

        const startDate = startIso
          ? new Date(startIso)
          : null;

        const endDate = endIso
          ? new Date(endIso)
          : null;

        if (
          startDate &&
          !Number.isNaN(startDate.getTime()) &&
          endDate &&
          !Number.isNaN(endDate.getTime())
        ) {
          dateCondition =
            "qt.issued_at BETWEEN ? AND ?";

          dateParams.push(
            startDate,
            endDate
          );
        }
      }

      let statusCondition = "";

      const queryParams = [
        departmentId,
        ...dateParams,
      ];

      if (
        status &&
        status !== "All Status"
      ) {
        let dbStatus =
          String(
            status
          ).toLowerCase();

        if (
          dbStatus === "skipped"
        ) {
          dbStatus =
            "cancelled";
        }

        statusCondition =
          "AND qt.status = ?";

        queryParams.push(
          dbStatus
        );
      }

      let searchCondition = "";

      if (search.trim()) {
        searchCondition = `
          AND (
            qt.queue_number LIKE ?
            OR p.patient_number LIKE ?
            OR d.name LIKE ?
          )
        `;

        const searchValue =
          `%${search.trim()}%`;

        queryParams.push(
          searchValue,
          searchValue,
          searchValue
        );
      }

      const [rows] =
        await pool.query(
          `
          SELECT

            qt.queue_id,
            qt.queue_number,
            qt.queue_sequence,
            qt.status,

            qt.issued_at,
            qt.called_at,
            qt.service_began_at,
            qt.completed_at,

            qt.is_priority,

            p.transaction_id,
            p.patient_number,

            d.department_id,
            d.name AS department,
            d.prefix

          FROM queue_ticket qt

          INNER JOIN patient p
            ON qt.transaction_id =
               p.transaction_id

          INNER JOIN department d
            ON qt.department_id =
               d.department_id

          WHERE
            qt.department_id = ?

            AND ${dateCondition}

            ${statusCondition}

            ${searchCondition}

          ORDER BY
            qt.issued_at DESC
          `,
          queryParams
        );

      const formattedRows =
        rows.map((row) => {
          let duration = null;

          if (
            row.service_began_at &&
            row.completed_at
          ) {
            const start =
              new Date(
                row.service_began_at
              ).getTime();

            const end =
              new Date(
                row.completed_at
              ).getTime();

            const seconds =
              Math.max(
                0,
                Math.floor(
                  (end - start) /
                    1000
                )
              );

            const hours =
              Math.floor(
                seconds / 3600
              );

            const minutes =
              Math.floor(
                (seconds % 3600) /
                  60
              );

            const remainingSeconds =
              seconds % 60;

            if (hours > 0) {
              duration =
                `${hours}:${String(
                  minutes
                ).padStart(
                  2,
                  "0"
                )}:${String(
                  remainingSeconds
                ).padStart(
                  2,
                  "0"
                )}`;
            } else {
              duration =
                `${minutes}:${String(
                  remainingSeconds
                ).padStart(
                  2,
                  "0"
                )}`;
            }
          }

          let waitingTime = null;

          if (
            row.issued_at &&
            row.called_at
          ) {
            const issued =
              new Date(
                row.issued_at
              ).getTime();

            const called =
              new Date(
                row.called_at
              ).getTime();

            const seconds =
              Math.max(
                0,
                Math.floor(
                  (called - issued) /
                    1000
                )
              );

            const minutes =
              Math.floor(
                seconds / 60
              );

            const remainingSeconds =
              seconds % 60;

            waitingTime =
              `${minutes}:${String(
                remainingSeconds
              ).padStart(
                2,
                "0"
              )}`;
          }

          let displayStatus =
            row.status;

          if (
            row.status ===
            "cancelled"
          ) {
            displayStatus =
              "Cancelled";
          }

          // Patients cleared by POST /reset/:departmentPrefix. They are
          // not skips, so they get their own label instead of being
          // reported as Cancelled.
          if (
            row.status ===
            "reset"
          ) {
            displayStatus =
              "Reset";
          }

          if (
            row.status ===
            "completed"
          ) {
            displayStatus =
              "Completed";
          }

          if (
            row.status ===
            "waiting"
          ) {
            displayStatus =
              "Waiting";
          }

          if (
            row.status ===
            "called"
          ) {
            displayStatus =
              "Called";
          }

          if (
            row.status ===
            "serving"
          ) {
            displayStatus =
              "Serving";
          }

          return {
            id:
              row.queue_id,

            queue_id:
              row.queue_id,

            queueNumber:
              row.queue_number,

            queue_number:
              row.queue_number,

            service:
              row.department,

            department:
              row.department,

            status:
              displayStatus,

            calledAt:
              row.called_at,

            called_at:
              row.called_at,

            startedAt:
              row.service_began_at,

            service_began_at:
              row.service_began_at,

            completedAt:
              row.completed_at,

            completed_at:
              row.completed_at,

            duration,

            waitingTime,

            transactionDate:
              row.issued_at,

            patientNumber:
              row.patient_number,

            isPriority:
              Boolean(
                row.is_priority
              ),

            terminal:
              null,

            skipReason:
              null,

            staff:
              null,
          };
        });

      return res.json({
        success: true,
        data:
          formattedRows,
      });
    } catch (error) {
      console.error(
        "GET queue history error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to retrieve queue history.",
        error:
          error.message,
      });
    }
  }
);

// ============================================================
// ADMIN REPORT ROWS
// GET /api/staff-queue/report?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
//
// Raw per-ticket rows (with the terminal each ticket was handled at)
// for the Admin "Reports" page. The department always comes from the
// authenticated admin's own profile, never from the client, so an
// admin can only read their own department. The client aggregates
// the rows into the Department / Terminal / Staff / Queue reports.
// ============================================================

router.get(
  "/report",
  authenticateRequest,
  authorizeRoles("admin"),
  async (req, res) => {
    try {
      const departmentId = req.user?.department_id;

      if (!departmentId) {
        return res.status(403).json({
          success: false,
          message:
            "Your account is not assigned to a department.",
        });
      }

      const isDateKey = (value) =>
        /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));

      const today = new Date().toISOString().slice(0, 10);

      const startDate = isDateKey(req.query.startDate)
        ? req.query.startDate
        : today;

      const endDate = isDateKey(req.query.endDate)
        ? req.query.endDate
        : startDate;

      const [rows] = await pool.query(
        `
        SELECT
          qt.queue_id,
          qt.queue_number,
          qt.status,
          qt.issued_at,
          qt.called_at,
          qt.service_began_at,
          qt.completed_at,
          qt.counter_id,

          (
            SELECT sts.staff_id
            FROM staff_terminal_session sts
            WHERE sts.counter_id = qt.counter_id
              AND qt.status = 'completed'
              AND qt.completed_at IS NOT NULL
              AND qt.completed_at >= sts.login_at
              AND qt.completed_at < COALESCE(sts.logout_at, CURRENT_TIMESTAMP)
            ORDER BY sts.login_at DESC, sts.session_id DESC
            LIMIT 1
          ) AS served_by_staff_id,

          c.prefix AS counter_prefix,
          c.counter_number,

          d.name AS department

        FROM queue_ticket qt

        INNER JOIN department d
          ON qt.department_id = d.department_id

        LEFT JOIN counter c
          ON qt.counter_id = c.counter_id

        WHERE qt.department_id = ?
          AND DATE(qt.issued_at) BETWEEN ? AND ?

        ORDER BY qt.issued_at ASC
        `,
        [departmentId, startDate, endDate]
      );

      const [sessions] = await pool.query(
        `
        SELECT
          sts.session_id,
          sts.staff_id,
          sts.counter_id,
          sts.login_at,
          sts.logout_at
        FROM staff_terminal_session sts
        INNER JOIN counter c
          ON c.counter_id = sts.counter_id
        WHERE c.department_id = ?
          AND sts.login_at >= CONCAT(?, ' 00:00:00')
          AND sts.login_at < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)
        ORDER BY sts.login_at ASC, sts.session_id ASC
        `,
        [departmentId, startDate, endDate]
      );

      return res.json({
        success: true,
        data: { rows, sessions },
      });
    } catch (error) {
      console.error("GET admin report rows error:", error);

      return res.status(500).json({
        success: false,
        message: "Failed to retrieve report data.",
        error: error.message,
      });
    }
  }
);

// ============================================================
// EXPORT ROUTER
// ============================================================

module.exports = router;
