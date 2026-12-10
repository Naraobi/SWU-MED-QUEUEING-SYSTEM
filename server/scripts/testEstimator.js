/*
 * Prints today's wait-time estimates per department from the real database.
 *
 *   cd server
 *   node scripts/testEstimator.js          # read-only: prints numbers
 *   node scripts/testEstimator.js --save   # also writes ai_queue_prediction rows
 *
 * First runs a few formula checks that need no database.
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const assert = require("assert");
const pool = require("../config/mysql");
const {
  estimateWaitMinutes,
  pickServiceMinutes,
  getDepartmentSnapshot,
  estimateForTicket,
  recalculateDepartment,
} = require("../services/waitTimeEstimator");

function checkFormula() {
  const e = estimateWaitMinutes;
  assert.strictEqual(e({ waitingAhead: 0, avgServiceMinutes: 5, activeStaffCount: 1 }), 0);
  assert.strictEqual(e({ waitingAhead: 4, avgServiceMinutes: 5, activeStaffCount: 2 }), 10);
  assert.strictEqual(
    e({ waitingAhead: 2, avgServiceMinutes: 6, activeStaffCount: 2, servingRemainingMinutes: 4 }),
    8
  );
  // No staff signed in still divides by 1, never by 0.
  assert.strictEqual(e({ waitingAhead: 3, avgServiceMinutes: 5, activeStaffCount: 0 }), 15);
  // Garbage in never gives NaN or a negative number.
  assert.strictEqual(e({ waitingAhead: NaN, avgServiceMinutes: undefined, activeStaffCount: null }), 0);
  assert.strictEqual(e({ waitingAhead: -5, avgServiceMinutes: -3, activeStaffCount: -1 }), 0);

  // Average service time fallback chain (needs >= 3 valid visits per level).
  const p = pickServiceMinutes;
  assert.deepStrictEqual(
    p({ today: { minutes: 6, count: 3 }, recent: { minutes: 9, count: 50 }, estTime: 10 }),
    { minutes: 6, source: "today" }
  );
  assert.deepStrictEqual(
    p({ today: { minutes: 6, count: 2 }, recent: { minutes: 9, count: 50 }, estTime: 10 }),
    { minutes: 9, source: "recent" }
  );
  assert.deepStrictEqual(
    p({ today: { minutes: null, count: 0 }, recent: { minutes: 4, count: 2 }, estTime: 10 }),
    { minutes: 10, source: "est_time" }
  );
  assert.deepStrictEqual(p({ today: undefined, recent: undefined, estTime: null }), {
    minutes: 5,
    source: "default",
  });
  // Never below 1 minute, whatever the source.
  assert.strictEqual(p({ today: { minutes: 0.05, count: 10 } }).minutes, 1);
  assert.strictEqual(p({ estTime: 0.5 }).minutes, 1);
  // MySQL returns AVG/COUNT as strings; they must still work.
  assert.deepStrictEqual(p({ today: { minutes: "7.5000", count: "4" } }), {
    minutes: 7.5,
    source: "today",
  });
  console.log("Formula checks passed.\n");
}

async function main() {
  checkFormula();

  const save = process.argv.includes("--save");
  const [departments] = await pool.query(
    "SELECT department_id, name FROM department ORDER BY name"
  );

  for (const department of departments) {
    const snapshot = save
      ? await recalculateDepartment(department.department_id)
      : await getDepartmentSnapshot(department.department_id);
    if (!snapshot) continue;

    console.log(`=== ${snapshot.department} (${snapshot.prefix || "no prefix"})`);
    console.table({
      queue_length: snapshot.queue_length,
      priority_count: snapshot.priority_count,
      active_staff_count: snapshot.active_staff_count,
      avg_service_minutes: `${snapshot.avg_service_minutes} (${snapshot.avg_service_source})`,
      avg_waiting_minutes: snapshot.avg_waiting_minutes,
      being_served_now: snapshot.serving_count,
      serving_remaining_minutes: snapshot.serving_remaining_minutes,
      predicted_waiting_time: snapshot.predicted_waiting_time,
    });

    const [waiting] = await pool.query(
      `SELECT queue_id, queue_number, is_priority FROM queue_ticket
       WHERE department_id = ? AND DATE(issued_at) = CURDATE() AND status = 'waiting'
       ORDER BY is_priority DESC, queue_sequence ASC`,
      [department.department_id]
    );

    if (waiting.length > 0) {
      const rows = [];
      for (const ticket of waiting) {
        const estimate = await estimateForTicket(ticket.queue_id);
        rows.push({
          ticket: ticket.queue_number,
          priority: Number(ticket.is_priority) === 1 ? "yes" : "",
          ahead: estimate?.waitingAhead ?? "?",
          wait_minutes: estimate?.estimatedWaitMinutes ?? "?",
        });
      }
      console.table(rows);
    }
  }

  console.log(save ? "\nSaved to ai_queue_prediction." : "\nRead-only run. Add --save to write ai_queue_prediction.");
}

main()
  .catch((error) => {
    console.error("Estimator test failed:", error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
