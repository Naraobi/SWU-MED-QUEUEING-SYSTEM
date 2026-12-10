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
  BLEND_WEIGHT_K,
  blendServiceMinutes,
  estimateWaitSeconds,
  minutesFromSeconds,
  formatWaitSeconds,
  getDepartmentSnapshot,
  estimateForTicket,
  recalculateDepartment,
} = require("../services/waitTimeEstimator");

function checkFormula() {
  // --- Per-ticket wait in seconds ---
  const w = estimateWaitSeconds;
  assert.strictEqual(w({ waitingAhead: 4, serviceSeconds: 300, activeStaffCount: 2 }), 600);
  assert.strictEqual(
    w({ waitingAhead: 2, serviceSeconds: 360, activeStaffCount: 2, servingRemainingSeconds: 240 }),
    480
  );
  // No staff signed in still divides by 1, never by 0.
  assert.strictEqual(w({ waitingAhead: 3, serviceSeconds: 300, activeStaffCount: 0 }), 900);
  // Still waiting: never under 30 s, never NaN or negative.
  assert.strictEqual(w({ waitingAhead: 0, serviceSeconds: 300, activeStaffCount: 1 }), 30);
  assert.strictEqual(w({ waitingAhead: NaN, serviceSeconds: undefined, activeStaffCount: null }), 30);
  assert.strictEqual(w({ waitingAhead: -5, serviceSeconds: -3, activeStaffCount: -1 }), 30);
  // Called/serving: 0.
  assert.strictEqual(w({ waitingAhead: 3, serviceSeconds: 300, isWaiting: false }), 0);

  // Old minute fields round up, so a short wait never reads 0.
  assert.strictEqual(minutesFromSeconds(30), 1);
  assert.strictEqual(minutesFromSeconds(0), 0);

  // --- Display text ---
  assert.strictEqual(formatWaitSeconds(45), "~45 sec");
  assert.strictEqual(formatWaitSeconds(7 * 60), "~7 min");
  assert.strictEqual(formatWaitSeconds(70 * 60), "~1 hr 10 min");
  assert.strictEqual(formatWaitSeconds(120 * 60), "~2 hr");

  // --- Service time blend: (k * prior + n * avg) / (k + n) ---
  const b = blendServiceMinutes;
  // No history: exactly the configured est_time.
  assert.strictEqual(b({ estTime: 5 }).minutes, 5);
  // est_time missing: 5-minute default.
  assert.strictEqual(b({ estTime: null }).minutes, 5);
  // 1 visit of 15 min barely moves it: (5*5 + 1*15) / 6 = 6.67
  assert.strictEqual(b({ estTime: 5, today: { minutes: 15, count: 1 } }).minutes.toFixed(2), "6.67");
  // 20 visits of 15 min: mostly real data, (5*5 + 20*15) / 25 = 13
  assert.strictEqual(b({ estTime: 5, today: { minutes: 15, count: 20 } }).minutes, 13);
  // Past days first, then today on top: prior = (5*5 + 5*9)/10 = 7; then (5*7 + 5*11)/10 = 9
  assert.strictEqual(
    b({ estTime: 5, recent: { minutes: 9, count: 5 }, today: { minutes: 11, count: 5 } }).minutes,
    9
  );
  // MySQL returns AVG/COUNT as strings.
  assert.strictEqual(b({ estTime: "5", today: { minutes: "15.0000", count: "20" } }).minutes, 13);
  // Never below 1 minute.
  assert.strictEqual(b({ estTime: 0.2 }).minutes, 1);

  console.log(`Formula checks passed (k = ${BLEND_WEIGHT_K}).\n`);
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
      est_time: `${snapshot.est_time} min (${snapshot.est_time_source})`,
      "n (valid visits)": `${snapshot.sample_count} = ${snapshot.today_count} today + ${snapshot.recent_count} past 14 days`,
      today_avg_minutes: snapshot.today_avg_minutes ? snapshot.today_avg_minutes.toFixed(2) : "-",
      past_avg_minutes: snapshot.recent_avg_minutes ? snapshot.recent_avg_minutes.toFixed(2) : "-",
      blended_service_minutes: snapshot.avg_service_minutes,
      queue_length: snapshot.queue_length,
      priority_count: snapshot.priority_count,
      active_staff_count: snapshot.active_staff_count,
      being_served_now: snapshot.serving_count,
      serving_remaining_seconds: snapshot.serving_remaining_seconds,
      new_ticket_wait: `${snapshot.predicted_waiting_seconds} s (${formatWaitSeconds(snapshot.predicted_waiting_seconds)})`,
      predicted_waiting_time_saved: `${snapshot.predicted_waiting_time} min`,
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
          wait_seconds: estimate?.estimatedWaitSeconds ?? "?",
          shows: estimate ? formatWaitSeconds(estimate.estimatedWaitSeconds) : "?",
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
