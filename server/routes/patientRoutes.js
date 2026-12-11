const express = require("express");
const { randomUUID } = require("crypto");

const pool = require("../config/mysql");
const { db } = require("../config/firebase");

const router = express.Router();
const { createRequestRateLimiter } = require("../middleware/rateLimiters");
const queueIssueRateLimit = createRequestRateLimiter([
  { name: "queue-ip-hour", max: 12000, windowMs: 60 * 60 * 1000, key: (req) => req.ip || req.socket?.remoteAddress || "unknown" },
  { name: "queue-kiosk-minute", max: 120, windowMs: 60 * 1000, key: (req) => `${req.ip || req.socket?.remoteAddress || "unknown"}:${req.body?.kiosk_id || "unknown"}` },
  { name: "queue-kiosk-global-minute", max: 300, windowMs: 60 * 1000, key: (req) => req.body?.kiosk_id || "unknown" },
]);
const {
  triggerQueuePrediction,
} = require("../services/queueTicketService");
const {
  estimateForTicket,
  estimateForNewTicket,
} = require("../services/waitTimeEstimator");

router.get("/public-kiosks", async (_req, res) => {
  try {
    res.set("Cache-Control", "no-store");
    const [rows] = await pool.query(
      "SELECT kiosk_id, name FROM `kiosk` WHERE LOWER(COALESCE(status, 'active')) = 'active' ORDER BY name ASC"
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    console.error("GET PUBLIC KIOSKS ERROR:", error);
    return res.status(500).json({ success: false, message: "Failed to retrieve public kiosks." });
  }
});

router.get("/departments/:kioskId", async (req, res) => {
  const { kioskId } = req.params;

  if (!kioskId) {
    return res.status(400).json({
      success: false,
      message: "Kiosk ID is required.",
    });
  }

  try {
    const [rows] = await pool.query(
      `
      SELECT
        department_id,
        name,
        classification,
        location,
        prefix,
        status,
        est_time,
        kiosk_id
      FROM department
      WHERE kiosk_id = ?
        AND status = 'active'
      ORDER BY name ASC
      `,
      [kioskId]
    );

    return res.json({
      success: true,
      data: rows,
    });
  } catch (error) {
    console.error(
      "Error loading departments by kiosk:",
      error
    );

    return res.status(500).json({
      success: false,
      message: "Failed to load departments.",
      error: error.message,
    });
  }
});

// Public, read-only data for lobby TV displays. Keep this response limited
// to queue numbers and terminal numbers; the protected staff queue API also
// returns patient records and must not be used by an unauthenticated display.
router.get("/display-queue/:kioskId", async (req, res) => {
  const { kioskId } = req.params;
  if (!kioskId) {
    return res.status(400).json({ success: false, message: "Kiosk ID is required." });
  }

  try {
    res.set("Cache-Control", "no-store");
    const [departments] = await pool.query(
      `SELECT department_id, name, prefix
       FROM department
       WHERE kiosk_id = ? AND status = 'active'
       ORDER BY name ASC`,
      [kioskId]
    );
    if (!departments.length) return res.json({ success: true, data: [] });

    const [waitingRows] = await pool.query(
      `SELECT qt.department_id, qt.queue_number, qt.status, qt.is_priority, qt.queue_sequence
       FROM queue_ticket qt
       INNER JOIN department d ON d.department_id = qt.department_id
       WHERE d.kiosk_id = ? AND d.status = 'active'
         AND DATE(qt.issued_at) = CURDATE() AND qt.status = 'waiting'
       ORDER BY qt.department_id, qt.is_priority DESC, qt.queue_sequence ASC`,
      [kioskId]
    );
    const [servingRows] = await pool.query(
      `SELECT qt.department_id, qt.queue_number, qt.status, qt.is_priority,
              c.counter_number, qt.called_at
       FROM queue_ticket qt
       INNER JOIN department d ON d.department_id = qt.department_id
       LEFT JOIN counter c ON c.counter_id = qt.counter_id
       WHERE d.kiosk_id = ? AND d.status = 'active'
         AND DATE(qt.issued_at) = CURDATE() AND qt.status IN ('called', 'serving')
       ORDER BY qt.department_id, qt.called_at DESC`,
      [kioskId]
    );

    const waitingByDepartment = new Map();
    for (const row of waitingRows) {
      const key = String(row.department_id);
      if (!waitingByDepartment.has(key)) waitingByDepartment.set(key, []);
      waitingByDepartment.get(key).push({
        queue_number: row.queue_number,
        status: row.status,
        is_priority: Boolean(row.is_priority),
        queue_sequence: row.queue_sequence,
      });
    }
    const servingByDepartment = new Map();
    for (const row of servingRows) {
      const key = String(row.department_id);
      if (!servingByDepartment.has(key)) servingByDepartment.set(key, {
        queue_number: row.queue_number,
        status: row.status,
        is_priority: Boolean(row.is_priority),
        counter_number: row.counter_number,
        called_at: row.called_at,
      });
    }

    return res.json({
      success: true,
      data: departments.map((department) => ({
        department,
        queue: {
          waitingQueue: waitingByDepartment.get(String(department.department_id)) || [],
          currentlyServing: servingByDepartment.get(String(department.department_id)) || null,
        },
      })),
    });
  } catch (error) {
    console.error("GET PUBLIC DISPLAY QUEUE ERROR:", error);
    return res.status(500).json({ success: false, message: "Failed to load display queue." });
  }
});


router.post("/queue", queueIssueRateLimit, async (req, res) => {
  const {
    kiosk_id,
    kiosk_name,
    department_id,
    department_name,
    queue_type,
    client_queue_id,
  } = req.body;

  /*
  |--------------------------------------------------------------------------
  | VALIDATION
  |--------------------------------------------------------------------------
  */

  if (!kiosk_id) {
    return res.status(400).json({
      success: false,
      message: "Kiosk ID is required.",
    });
  }

  if (!department_id) {
    return res.status(400).json({
      success: false,
      message: "Department ID is required.",
    });
  }

  if (!department_name) {
    return res.status(400).json({
      success: false,
      message: "Department name is required.",
    });
  }

  if (!queue_type) {
    return res.status(400).json({
      success: false,
      message: "Queue type is required.",
    });
  }

  const isPriority =
    String(queue_type).toLowerCase() === "priority";


  /*
  |--------------------------------------------------------------------------
  | GET MYSQL CONNECTION
  |--------------------------------------------------------------------------
  */

  const connection = await pool.getConnection();


  /*
  |--------------------------------------------------------------------------
  | VARIABLES
  |--------------------------------------------------------------------------
  |
  | These are declared outside the try block because they are also needed
  | after the MySQL transaction commits when synchronizing Firebase.
  |--------------------------------------------------------------------------
  */

  let transactionId = null;
  let queueId = null;
  let queueData = null;


  try {
    /*
    |--------------------------------------------------------------------------
    | START MYSQL TRANSACTION
    |--------------------------------------------------------------------------
    */

    await connection.beginTransaction();

    // Offline retries reuse the same client-generated queue ID. If the first
    // request committed but its response was lost, return that ticket instead
    // of creating a duplicate when the browser retries its outbox item.
    if (client_queue_id) {
      const [existingTickets] = await connection.query(
        `
        SELECT qt.queue_id, qt.queue_number, qt.queue_sequence, qt.status,
               qt.is_priority, qt.issued_at, d.department_id, d.name AS department,
               d.kiosk_id, d.est_time, p.transaction_id, p.location AS kiosk
        FROM queue_ticket qt
        INNER JOIN department d ON d.department_id = qt.department_id
        INNER JOIN patient p ON p.transaction_id = qt.transaction_id
        WHERE qt.queue_id = ?
        LIMIT 1
        FOR UPDATE
        `,
        [client_queue_id]
      );

      if (existingTickets.length) {
        await connection.commit();
        const existing = existingTickets[0];
        return res.json({
          success: true,
          data: {
            ...existing,
            patient_number: existing.queue_number,
            queue_type: Number(existing.is_priority) ? 'Priority' : 'Regular',
          },
        });
      }
    }


    /*
    |--------------------------------------------------------------------------
    | VERIFY DEPARTMENT
    |--------------------------------------------------------------------------
    |
    | The selected department must:
    |
    | - exist
    | - be active
    | - belong to the selected kiosk
    |
    | Actual MySQL table:
    | department
    |--------------------------------------------------------------------------
    */

    const [departments] = await connection.query(
      `
      SELECT
        department_id,
        name,
        prefix,
        est_time,
        kiosk_id,
        status
      FROM department
      WHERE department_id = ?
        AND kiosk_id = ?
        AND status = 'active'
      LIMIT 1
      `,
      [department_id, kiosk_id]
    );


    /*
    |--------------------------------------------------------------------------
    | DEPARTMENT NOT FOUND
    |--------------------------------------------------------------------------
    */

    if (departments.length === 0) {
      await connection.rollback();

      return res.status(400).json({
        success: false,
        message:
          "The selected department is not available at this kiosk.",
      });
    }


    const department = departments[0];


    /*
    |--------------------------------------------------------------------------
    | USE DATABASE VALUES
    |--------------------------------------------------------------------------
    |
    | The MySQL department table is authoritative for:
    |
    | - department name
    | - prefix
    | - estimated time
    | - kiosk ID
    |--------------------------------------------------------------------------
    */

    const finalDepartmentName =
      department.name;

    const prefix =
      department.prefix;


    /*
    |--------------------------------------------------------------------------
    | GET TODAY'S LAST QUEUE SEQUENCE
    |--------------------------------------------------------------------------
    |
    | Queue sequence starts from 001 each day.
    |
    | Example:
    |
    | Regular:
    | IN-001
    | IN-002
    |
    | Priority:
    | P-IN-001
    | P-IN-002
    |--------------------------------------------------------------------------
    */

    const [sequenceRows] =
      await connection.query(
        `
        SELECT
          COALESCE(
            MAX(queue_sequence),
            0
          ) AS last_sequence
        FROM queue_ticket
        WHERE department_id = ?
          AND is_priority = ?
          AND issued_at >= CURDATE()
          AND issued_at < DATE_ADD(
            CURDATE(),
            INTERVAL 1 DAY
          )
        `,
        [department_id, isPriority ? 1 : 0]
      );


    const lastSequence =
      Number(
        sequenceRows[0]?.last_sequence
      ) || 0;

    const nextSequence =
      lastSequence + 1;


    /*
    |--------------------------------------------------------------------------
    | GENERATE QUEUE NUMBER
    |--------------------------------------------------------------------------
    */

    const paddedSequence =
      String(nextSequence).padStart(
        3,
        "0"
      );

    const regularQueueNumber =
      `${prefix}-${paddedSequence}`;

    const queueNumber =
      isPriority
        ? `P-${regularQueueNumber}`
        : regularQueueNumber;


    /*
    |--------------------------------------------------------------------------
    | GENERATE UUIDS
    |--------------------------------------------------------------------------
    |
    | patient.transaction_id
    | queue_ticket.queue_id
    |
    | These same IDs will be used as Firebase document IDs.
    |--------------------------------------------------------------------------
    */

    transactionId =
      randomUUID();

    queueId =
      client_queue_id || randomUUID();


    /*
    |--------------------------------------------------------------------------
    | INSERT PATIENT INTO MYSQL
    |--------------------------------------------------------------------------
    |
    | Actual MySQL patient table:
    |
    | transaction_id
    | department
    | location
    | patient_number
    |--------------------------------------------------------------------------
    */

    await connection.query(
      `
      INSERT INTO patient (
        transaction_id,
        department,
        location,
        patient_number
      )
      VALUES (?, ?, ?, ?)
      `,
      [
        transactionId,
        finalDepartmentName,
        kiosk_name || "",
        queueNumber,
      ]
    );


    /*
    |--------------------------------------------------------------------------
    | INSERT QUEUE TICKET INTO MYSQL
    |--------------------------------------------------------------------------
    |
    | Actual queue_ticket fields:
    |
    | queue_id
    | department_id
    | transaction_id
    | queue_number
    | queue_sequence
    | issued_at
    | called_at
    | service_began_at
    | completed_at
    | status
    | is_priority
    |
    | We DO NOT insert:
    |
    | - counter_id
    | - skip_reason
    |--------------------------------------------------------------------------
    */

    await connection.query(
      `
      INSERT INTO queue_ticket (
        queue_id,
        department_id,
        transaction_id,
        queue_number,
        queue_sequence,
        called_at,
        service_began_at,
        completed_at,
        status,
        is_priority
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        queueId,
        department.department_id,
        transactionId,
        queueNumber,
        nextSequence,
        null,
        null,
        null,
        "waiting",
        isPriority ? 1 : 0,
      ]
    );

    await connection.commit();

    void triggerQueuePrediction(
      "queue_created",
      queueId
    );
    /*
    |--------------------------------------------------------------------------
    | PREPARE RESPONSE / FIREBASE DATA
    |--------------------------------------------------------------------------
    */

    queueData = {
      transaction_id:
        transactionId,

      queue_id:
        queueId,

      queue_number:
        queueNumber,

      queue_sequence:
        nextSequence,

      patient_number:
        queueNumber,

      department_id:
        department.department_id,

      department:
        finalDepartmentName,

      kiosk_id:
        department.kiosk_id,

      kiosk:
        kiosk_name || "",

      queue_type:
        isPriority
          ? "Priority"
          : "Regular",

      is_priority:
        isPriority,

      status:
        "waiting",

      called_at:
        null,

      service_began_at:
        null,

      completed_at:
        null,

      est_time:
        department.est_time,
    };


    /*
    |--------------------------------------------------------------------------
    | SYNCHRONIZE PATIENT TO FIREBASE
    |--------------------------------------------------------------------------
    |
    | Firebase collection:
    |
    | patients
    |
    | Document ID:
    |
    | transaction_id
    |
    |--------------------------------------------------------------------------
    */

    let firebaseSynced = true;
    let firebaseError = null;

    try {
      await db
        .collection("patients")
        .doc(transactionId)
        .set({
          transaction_id:
            transactionId,

          department:
            finalDepartmentName,

          location:
            kiosk_name || "",

          patient_number:
            queueNumber,

          kiosk_id:
            department.kiosk_id,

          kiosk:
            kiosk_name || "",

          department_id:
            department.department_id,

          created_at:
            new Date(),
        });


      /*
      |--------------------------------------------------------------------------
      | SYNCHRONIZE QUEUE TICKET TO FIREBASE
      |--------------------------------------------------------------------------
      |
      | Firebase collection:
      |
      | queue_tickets
      |
      | Document ID:
      |
      | queue_id
      |--------------------------------------------------------------------------
      */

      await db
        .collection("queue_tickets")
        .doc(queueId)
        .set({
          queue_id:
            queueId,

          department_id:
            department.department_id,

          transaction_id:
            transactionId,

          queue_number:
            queueNumber,

          queue_sequence:
            nextSequence,

          kiosk_id:
            department.kiosk_id,

          kiosk:
            kiosk_name || "",

          department:
            finalDepartmentName,

          queue_type:
            isPriority
              ? "Priority"
              : "Regular",

          is_priority:
            isPriority,

          status:
            "waiting",

          issued_at:
            new Date(),

          called_at:
            null,

          service_began_at:
            null,

          completed_at:
            null,

          est_time:
            department.est_time,
        });


      console.log(
        `Firebase sync successful: ${queueNumber}`
      );

    } catch (firebaseSyncError) {
      firebaseSynced = false;

      firebaseError =
        firebaseSyncError.message;

      console.error(
        "Firebase synchronization failed:",
        firebaseSyncError
      );
    }


    /*
    |--------------------------------------------------------------------------
    | RETURN CREATED QUEUE
    |--------------------------------------------------------------------------
    */

    return res.status(201).json({
      success: true,

      message:
        "Queue ticket created successfully.",

      firebase_synced:
        firebaseSynced,

      ...(firebaseError && {
        firebase_error:
          firebaseError,
      }),

      data:
        queueData,
    });

  } catch (error) {

    /*
    |--------------------------------------------------------------------------
    | MYSQL ROLLBACK
    |--------------------------------------------------------------------------
    |
    | This only happens when the MySQL transaction itself fails.
    |
    | Firebase errors after commit do NOT reach this rollback.
    |--------------------------------------------------------------------------
    */

    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error(
        "Rollback error:",
        rollbackError
      );
    }


    /*
    |--------------------------------------------------------------------------
    | LOG ERROR
    |--------------------------------------------------------------------------
    */

    console.error(
      "Error creating patient queue:",
      error
    );


    /*
    |--------------------------------------------------------------------------
    | RETURN ERROR
    |--------------------------------------------------------------------------
    */

    return res.status(500).json({
      success: false,

      message:
        "Failed to create queue ticket.",

      error:
        error.message,
    });

  } finally {

    /*
    |--------------------------------------------------------------------------
    | RELEASE MYSQL CONNECTION
    |--------------------------------------------------------------------------
    */

    connection.release();
  }
});


/*
|--------------------------------------------------------------------------
| GET QUEUE TICKET
|--------------------------------------------------------------------------
|
| GET /api/patients/queue/:queueId
|
| Used by:
|
| - QR tracker
| - Patient ticket retrieval
| - Queue monitoring
|
| Currently reads from MySQL because MySQL is the local queue source.
|
| Uses transaction_id instead of patient_id.
|--------------------------------------------------------------------------
*/

router.get(
  "/queue/:queueId",
  async (req, res) => {

    const { queueId } = req.params;

    if (!queueId) {
      return res.status(400).json({
        success: false,
        message: "Queue ID is required.",
      });
    }

    try {

      /*
      |--------------------------------------------------------------------------
      | GET QUEUE TICKET
      |--------------------------------------------------------------------------
      */

      const [rows] = await pool.query(
        `
        SELECT
          qt.queue_id,
          qt.issued_at,
          qt.department_id,
          qt.transaction_id,
          qt.queue_number,
          qt.queue_sequence,
          qt.called_at,
          qt.service_began_at,
          qt.completed_at,
          qt.status,
          qt.is_priority,

          p.transaction_id AS patient_transaction_id,
          p.department,
          p.location,
          p.patient_number

        FROM queue_ticket qt

        INNER JOIN patient p
          ON qt.transaction_id = p.transaction_id

        WHERE qt.queue_id = ?

        LIMIT 1
        `,
        [queueId]
      );


      /*
      |--------------------------------------------------------------------------
      | QUEUE NOT FOUND
      |--------------------------------------------------------------------------
      */

      if (rows.length === 0) {
        return res.status(404).json({
          success: false,
          message: "Queue ticket not found.",
        });
      }


      const ticket = rows[0];


      /*
      |--------------------------------------------------------------------------
      | GET TODAY'S AI PREDICTION
      |--------------------------------------------------------------------------
      */

      const [predictionRows] = await pool.query(
        `
        SELECT
          prediction_id,
          department_id,
          prediction_date,
          queue_length,
          priority_count,
          active_staff_count,
          avg_service_minutes,
          avg_waiting_minutes,
          predicted_waiting_time,
          generated_at,
          updated_at

        FROM ai_queue_prediction

        WHERE department_id = ?
          AND prediction_date = CURDATE()

        LIMIT 1
        `,
        [ticket.department_id]
      );


      /*
      |--------------------------------------------------------------------------
      | AI PREDICTION
      |--------------------------------------------------------------------------
      */

      const prediction =
        predictionRows.length > 0
          ? predictionRows[0]
          : null;

      const ownEstimate =
        await estimateForTicket(ticket.queue_id);


      /*
      |--------------------------------------------------------------------------
      | RETURN QUEUE + AI PREDICTION
      |--------------------------------------------------------------------------
      */

      return res.json({
        success: true,

        data: {
          ...ticket,

          // This ticket's own estimate (people ahead of it, not the whole queue)
          estimated_waiting_minutes:
            ownEstimate
              ? ownEstimate.estimatedWaitMinutes
              : 0,

          estimated_waiting_seconds:
            ownEstimate
              ? ownEstimate.estimatedWaitSeconds
              : 0,

          // AI prediction information
          ai_prediction: prediction
            ? {
                prediction_id:
                  prediction.prediction_id,

                prediction_date:
                  prediction.prediction_date,

                queue_length:
                  Number(
                    prediction.queue_length
                  ) || 0,

                priority_count:
                  Number(
                    prediction.priority_count
                  ) || 0,

                active_staff_count:
                  Number(
                    prediction.active_staff_count
                  ) || 0,

                avg_service_minutes:
                  Number(
                    prediction.avg_service_minutes
                  ) || 0,

                avg_waiting_minutes:
                  Number(
                    prediction.avg_waiting_minutes
                  ) || 0,

                predicted_waiting_time:
                  Number(
                    prediction.predicted_waiting_time
                  ) || 0,

                generated_at:
                  prediction.generated_at,

                updated_at:
                  prediction.updated_at,
              }
            : null,
        },
      });

    } catch (error) {

      console.error(
        "Error retrieving queue ticket:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to retrieve queue ticket.",
        error: error.message,
      });
    }
  }
);

/*
|--------------------------------------------------------------------------
| GET WAITING COUNT FOR DEPARTMENT
|--------------------------------------------------------------------------
|
| GET /api/patients/waiting-count/:departmentId
|
| Returns the number of patients currently waiting.
|--------------------------------------------------------------------------
*/

router.get(
  "/waiting-count/:departmentId",
  async (req, res) => {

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

    // Live data: never let a browser or proxy reuse an old estimate.
    res.set("Cache-Control", "no-store");

    try {

      /*
        ?queueId=<id> gives that ticket's own estimate (people ahead of
        it, priority first). Without it, the estimate is for a new
        ticket joining now; ?priority=1 makes that a priority ticket,
        which only queues behind other priority tickets.
      */
      const queueId =
        typeof req.query.queueId === "string"
          ? req.query.queueId
          : "";

      const ticketEstimate = queueId
        ? await estimateForTicket(queueId)
        : null;

      const estimate =
        ticketEstimate &&
        String(ticketEstimate.snapshot.department_id) ===
          String(departmentId)
          ? ticketEstimate
          : await estimateForNewTicket(
              departmentId,
              req.query.priority === "1"
            );

      if (!estimate) {
        return res.status(404).json({
          success: false,
          message: "Department not found.",
        });
      }

      const { snapshot } = estimate;

      return res.json({
        success: true,

        data: {
          waiting_count: snapshot.queue_length,

          average_service_minutes:
            snapshot.avg_service_minutes,

          active_counters:
            snapshot.active_staff_count,

          est_time: snapshot.est_time,

          people_ahead: estimate.waitingAhead,

          // "new" for a ticket not taken yet; otherwise the ticket's status.
          status: estimate.status,

          estimated_wait_seconds:
            estimate.estimatedWaitSeconds,

          estimated_wait_minutes:
            estimate.estimatedWaitMinutes,
        },
      });

    } catch (error) {

      console.error(
        "Error getting waiting count:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          "Failed to get waiting count.",
        error:
          error.message,
      });
    }
  }
);


/*
|--------------------------------------------------------------------------
| EXPORT ROUTER
|--------------------------------------------------------------------------
*/

module.exports = router;
