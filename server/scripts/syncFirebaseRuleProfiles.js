// Backfill UID-keyed Firestore identity documents required by the new
// least-privilege Firebase rules. Run once on the on-prem server after deploy.
const path = require("path");
const dotenv = require("dotenv");
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const pool = require("../config/mysql");
const { db } = require("../config/firebase");

async function run() {
  const [rows] = await pool.query(`
    SELECT u.user_id, u.firebase_uid, u.first_name, u.last_name, u.email,
           u.role_id, r.role, u.department_id, u.status
    FROM \`user\` u LEFT JOIN \`role\` r ON r.role_id = u.role_id
    WHERE u.firebase_uid IS NOT NULL AND u.firebase_uid <> ''
  `);

  let synced = 0;
  for (const user of rows) {
    await db.collection("users").doc(String(user.firebase_uid)).set({
      user_id: user.user_id,
      firebase_uid: user.firebase_uid,
      first_name: user.first_name || "",
      last_name: user.last_name || "",
      email: user.email || "",
      role_id: user.role_id || null,
      role: String(user.role || "").trim().toLowerCase(),
      department_id: user.department_id || null,
      status: String(user.status || "inactive").trim().toLowerCase() === "active" ? "Active" : "Inactive",
      updated_at: new Date().toISOString(),
    }, { merge: true });
    synced += 1;
  }

  console.log(`Synchronized ${synced} UID-keyed Firebase user profiles.`);
  await pool.end();
}

run().catch(async (error) => {
  console.error("Failed to synchronize Firebase rule profiles:", error.message);
  await pool.end().catch(() => {});
  process.exitCode = 1;
});
