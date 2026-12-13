
const express = require("express");
const pool = require("../config/mysql");

const router = express.Router();
const { authenticateRequest, authorizeRoles } = require("../middleware/authMiddleware");

// Counter data and assignments are staff operations; administrative writes
// are limited to admins and superadmins.
router.use(authenticateRequest);

const {
  getCounters,
  getCounterById,
  createCounter,
  updateCounter,
  deleteCounter,
  assignCounter,
  releaseCounter,
  getStaffCounter,
} = require("../services/counterService");
const { getDepartments } = require("../services/departmentService");

function userRole(req) {
  return String(req.user?.role || "").trim().toLowerCase();
}

async function counterForRequest(req, res, counterId) {
  const role = userRole(req);
  if (!["staff", "admin", "superadmin"].includes(role)) {
    res.status(403).json({ success: false, message: "You are not authorized to access counters." });
    return null;
  }
  const counter = await getCounterById(counterId);
  if (!counter) {
    res.status(404).json({ success: false, message: "Counter not found" });
    return null;
  }
  if (role === "superadmin") return counter;
  if (role === "admin" && String(counter.department_id) === String(req.user.department_id || "")) return counter;
  if (role === "staff" && String(counter.assigned_staff_id || "") === String(req.user.user_id || "")) return counter;
  res.status(403).json({ success: false, message: "You may access counters only within your authorization scope." });
  return null;
}

async function counterForAssignment(req, res, counterId) {
  const role = userRole(req);
  if (!["staff", "admin", "superadmin"].includes(role)) {
    res.status(403).json({ success: false, message: "You are not authorized to assign counters." });
    return null;
  }
  const counter = await getCounterById(counterId);
  if (!counter) {
    res.status(404).json({ success: false, message: "Counter not found" });
    return null;
  }
  if (role === "superadmin") return counter;
  if (String(counter.department_id || "") !== String(req.user.department_id || "")) {
    res.status(403).json({ success: false, message: "You may assign counters only in your department." });
    return null;
  }
  if (role === "staff" && counter.assigned_staff_id
    && String(counter.assigned_staff_id) !== String(req.user.user_id || "")) {
    res.status(403).json({ success: false, message: "This counter is assigned to another staff member." });
    return null;
  }
  return counter;
}

async function assignedStaffMatchesDepartment(staffId, departmentId) {
  if (!staffId) return true;
  const [rows] = await pool.query(
    "SELECT u.user_id FROM `user` u INNER JOIN `role` r ON r.role_id = u.role_id WHERE u.user_id = ? AND u.department_id = ? AND LOWER(r.role) = 'staff' LIMIT 1",
    [staffId, departmentId]
  );
  return rows.length > 0;
}

// =====================================================
// GET ALL COUNTERS
// GET /api/counters
// =====================================================

router.get("/", async (req, res) => {
  try {
    const role = userRole(req);
    if (!["staff", "admin", "superadmin"].includes(role)) {
      return res.status(403).json({ success: false, message: "You are not authorized to access counters." });
    }
    const counters = await getCounters();
    let visibleCounters = counters;
    if (role !== "superadmin") {
      const departmentIds = new Set();
      const userDepartmentId = req.user.department_id ?? req.user.departmentId ?? req.user.department?.department_id ?? req.user.department?.id;
      if (userDepartmentId != null && String(userDepartmentId)) departmentIds.add(String(userDepartmentId));

      // Resolve department aliases from the canonical department record. This
      // keeps admin scope intact when an account stores a department name or
      // camelCase ID while counters use the database department_id.
      const rawDepartmentName = typeof req.user.department === "object"
        ? (req.user.department.department_name ?? req.user.department.name)
        : (req.user.department ?? req.user.department_name);
      const departmentName = String(rawDepartmentName || "").trim().toLowerCase();
      if (departmentName || departmentIds.size === 0) {
        const departments = await getDepartments();
        const matchingDepartments = departments.filter((department) => {
          const id = department.department_id ?? department.id ?? department.departmentId;
          const name = String(department.department_name ?? department.name ?? "").trim().toLowerCase();
          return (userDepartmentId != null && String(id) === String(userDepartmentId)) || (departmentName && name === departmentName);
        });
        matchingDepartments.forEach((department) => {
          const id = department.department_id ?? department.id ?? department.departmentId;
          if (id != null) departmentIds.add(String(id));
        });
      }

      visibleCounters = counters.filter((counter) => departmentIds.has(String(counter.department_id ?? counter.departmentId ?? "")));
    }

    return res.status(200).json({
      success: true,
      data: visibleCounters,
    });
  } catch (error) {
    console.error(
      "GET /api/counters error:",
      error
    );

    return res.status(500).json({
      success: false,
      message:
        error.message ||
        "Failed to retrieve counters",
    });
  }
});

// =====================================================
// GET STAFF'S CURRENT COUNTER
// GET /api/counters/staff/:staffId
//
// IMPORTANT:
// This route MUST come before GET /:id.
// Otherwise Express may interpret "staff" as an ID.
// =====================================================

router.get(
  "/staff/:staffId",
  async (req, res) => {
    try {
      const { staffId } = req.params;

      if (!staffId) {
        return res.status(400).json({
          success: false,
          message: "Staff ID is required",
        });
      }

      const role = userRole(req);
      if (role === "staff" && String(staffId) !== String(req.user.user_id || "")) {
        return res.status(403).json({ success: false, message: "You may view only your own counter assignment." });
      }
      if (!["staff", "admin", "superadmin"].includes(role)) {
        return res.status(403).json({ success: false, message: "You are not authorized to view counter assignments." });
      }

      const counter =
        await getStaffCounter(staffId);

      if (role === "admin") {
        const [staffRows] = await pool.query(
          "SELECT department_id FROM `user` WHERE user_id = ? LIMIT 1",
          [staffId]
        );
        if (!staffRows.length || String(staffRows[0].department_id || "") !== String(req.user.department_id || "")) {
          return res.status(403).json({ success: false, message: "You may view assignments only for staff in your department." });
        }
      }
      if (counter && role === "admin" && String(counter.department_id) !== String(req.user.department_id || "")) {
        return res.status(403).json({ success: false, message: "You may view assignments only in your department." });
      }

      return res.status(200).json({
        success: true,
        data: counter,
      });
    } catch (error) {
      console.error(
        "GET /api/counters/staff/:staffId error:",
        error
      );

      return res.status(500).json({
        success: false,
        message:
          error.message ||
          "Failed to retrieve staff counter",
      });
    }
  }
);

// =====================================================
// ASSIGN COUNTER / TERMINAL TO STAFF
// POST /api/counters/:id/assign
//
// Body:
// {
//   "staff_id": "STAFF-ID"
// }
//
// Rules are enforced inside counterService.js:
// - Staff must exist.
// - Terminal must exist.
// - Staff and terminal must belong to same department.
// - Terminal must be active.
// - Terminal cannot belong to another staff member.
// - Staff cannot have another terminal assigned.
// - Assignment is performed atomically in MySQL.
// =====================================================

router.post(
  "/:id/assign",
  authorizeRoles("staff", "admin", "superadmin"),
  async (req, res) => {
    try {
      const { id } = req.params;
      const { staff_id } = req.body;

      if (!id) {
        return res.status(400).json({
          success: false,
          message: "Counter ID is required",
        });
      }

      if (!staff_id) {
        return res.status(400).json({
          success: false,
          message: "Staff ID is required",
        });
      }

      if (userRole(req) === "staff" && String(staff_id) !== String(req.user.user_id || "")) {
        return res.status(403).json({ success: false, message: "Staff may assign a counter only to themselves." });
      }
      const counter = await counterForAssignment(req, res, id);
      if (!counter) return;
      if (!(await assignedStaffMatchesDepartment(staff_id, counter.department_id))) {
        return res.status(400).json({ success: false, message: "Assigned staff must be staff in the counter's department." });
      }

      const assignedCounter =
        await assignCounter(
          id,
          staff_id
        );

      return res.status(200).json({
        success: true,
        message:
          "Counter assigned successfully",
        data: assignedCounter,
      });
    } catch (error) {
      console.error(
        "POST /api/counters/:id/assign error:",
        error
      );

      const message =
        error.message ||
        "Failed to assign counter";

      let statusCode = 400;

      if (
        message ===
          "Counter not found" ||
        message ===
          "Staff user not found"
      ) {
        statusCode = 404;
      }

      return res.status(statusCode).json({
        success: false,
        message,
      });
    }
  }
);

// =====================================================
// RELEASE COUNTER / TERMINAL FROM STAFF
// POST /api/counters/:id/release
//
// Body:
// {
//   "staff_id": "STAFF-ID"
// }
//
// IMPORTANT:
// The staff ID is required.
// The service verifies that this staff member actually
// owns the terminal before releasing it.
// =====================================================

router.post(
  "/:id/release",
  authorizeRoles("staff", "admin", "superadmin"),
  async (req, res) => {
    try {
      const { id } = req.params;
      const { staff_id } = req.body;

      if (!id) {
        return res.status(400).json({
          success: false,
          message: "Counter ID is required",
        });
      }

      if (!staff_id) {
        return res.status(400).json({
          success: false,
          message: "Staff ID is required",
        });
      }

      if (userRole(req) === "staff" && String(staff_id) !== String(req.user.user_id || "")) {
        return res.status(403).json({ success: false, message: "Staff may release only their own counter assignment." });
      }
      const counter = await counterForRequest(req, res, id);
      if (!counter) return;
      const result =
        await releaseCounter(
          id,
          staff_id
        );

      /*
      IMPORTANT:
      A release that matched no row means the counter is not assigned to
      this staff member any more: it was already free, or it now belongs
      to somebody else. The request itself was handled correctly, so the
      status stays 200, but `released` is what tells the client whether
      the counter was actually freed.

      Reporting success: true on its own would let a no-op release look
      exactly like a successful one.
      */

      const released =
        result?.released === true;

      return res.status(200).json({
        success: true,

        released,

        message: released
          ? "Counter released successfully"
          : "Counter was not assigned to this staff member",

        data: {
          ...result,

          released,
        },
      });
    } catch (error) {
      console.error(
        "POST /api/counters/:id/release error:",
        error
      );

      const message =
        error.message ||
        "Failed to release counter";

      let statusCode = 400;

      if (
        message ===
        "Counter not found"
      ) {
        statusCode = 404;
      }

      return res.status(statusCode).json({
        success: false,
        message,
      });
    }
  }
);

// =====================================================
// GET COUNTER BY ID
// GET /api/counters/:id
//
// IMPORTANT:
// This must remain AFTER /staff/:staffId.
// =====================================================

router.get(
  "/:id",
  async (req, res) => {
    try {
      const { id } = req.params;

      if (!id) {
        return res.status(400).json({
          success: false,
          message: "Counter ID is required",
        });
      }

      const counter =
        await getCounterById(id);

      if (!counter) {
        return res.status(404).json({ success: false, message: "Counter not found" });
      }
      const role = userRole(req);
      if (!["staff", "admin", "superadmin"].includes(role)) {
        return res.status(403).json({ success: false, message: "You are not authorized to access counters." });
      }
      if (role === "admin" && String(counter.department_id) !== String(req.user.department_id || "")) {
        return res.status(403).json({ success: false, message: "You may access counters only in your department." });
      }
      if (role === "staff" && String(counter.assigned_staff_id || "") !== String(req.user.user_id || "")) {
        return res.status(403).json({ success: false, message: "You may access only your assigned counter." });
      }

      return res.status(200).json({
        success: true,
        data: counter,
      });
    } catch (error) {
      console.error(
        "GET /api/counters/:id error:",
        error
      );

      const statusCode =
        error.message ===
        "Counter not found"
          ? 404
          : 500;

      return res.status(statusCode).json({
        success: false,
        message:
          error.message ||
          "Failed to retrieve counter",
      });
    }
  }
);

// =====================================================
// CREATE COUNTER
// POST /api/counters
//
// Expected body:
// {
//   department_id,
//   counter_number,
//   prefix,
//   assigned_staff_id,
//   status
// }
// =====================================================

router.post(
  "/",
  authorizeRoles("admin", "superadmin"),
  async (req, res) => {
    try {
      // Admins always create terminals in the department from their
      // authenticated database profile; never trust a department supplied
      // by the client form. Superadmins may choose the department.
      const departmentId = userRole(req) === "admin" ? req.user.department_id : req.body?.department_id;
      if (!departmentId) {
        return res.status(400).json({ success: false, message: "Department ID is required." });
      }
      if (!(await assignedStaffMatchesDepartment(req.body?.assigned_staff_id, departmentId))) {
        return res.status(400).json({ success: false, message: "Assigned staff must be staff in the counter's department." });
      }
      const counter =
        await createCounter(
          {
            ...req.body,
            department_id: departmentId,
          }
        );

      return res.status(201).json({
        success: true,
        message:
          "Counter created successfully",
        data: counter,
      });
    } catch (error) {
      console.error(
        "POST /api/counters error:",
        error
      );

      return res.status(400).json({
        success: false,
        message:
          error.message ||
          "Failed to create counter",
      });
    }
  }
);

// =====================================================
// UPDATE COUNTER
// PUT /api/counters/:id
// =====================================================

router.put(
  "/:id",
  authorizeRoles("admin", "superadmin"),
  async (req, res) => {
    try {
      const { id } = req.params;

      if (!id) {
        return res.status(400).json({
          success: false,
          message: "Counter ID is required",
        });
      }

      const existingCounter = await counterForRequest(req, res, id);
      if (!existingCounter) return;
      if (userRole(req) === "admin" && req.body?.department_id
        && String(req.body.department_id) !== String(existingCounter.department_id)) {
        return res.status(403).json({ success: false, message: "You may not move a counter outside your department." });
      }
      const resultingDepartmentId = req.body?.department_id || existingCounter.department_id;
      if (!(await assignedStaffMatchesDepartment(req.body?.assigned_staff_id ?? existingCounter.assigned_staff_id, resultingDepartmentId))) {
        return res.status(400).json({ success: false, message: "Assigned staff must be staff in the counter's department." });
      }

      const counter =
        await updateCounter(
          id,
          req.body
        );

      return res.status(200).json({
        success: true,
        message:
          "Counter updated successfully",
        data: counter,
      });
    } catch (error) {
      console.error(
        "PUT /api/counters/:id error:",
        error
      );

      const statusCode =
        error.message ===
        "Counter not found"
          ? 404
          : 400;

      return res.status(statusCode).json({
        success: false,
        message:
          error.message ||
          "Failed to update counter",
      });
    }
  }
);

// =====================================================
// DELETE COUNTER
// DELETE /api/counters/:id
// =====================================================

router.delete(
  "/:id",
  authorizeRoles("admin", "superadmin"),
  async (req, res) => {
    try {
      const { id } = req.params;

      if (!id) {
        return res.status(400).json({
          success: false,
          message: "Counter ID is required",
        });
      }

      const existingCounter = await counterForRequest(req, res, id);
      if (!existingCounter) return;

      const result =
        await deleteCounter(id);

      return res.status(200).json({
        success: true,
        message:
          "Counter deleted successfully",
        data: result,
      });
    } catch (error) {
      console.error(
        "DELETE /api/counters/:id error:",
        error
      );

      const statusCode =
        error.message ===
        "Counter not found"
          ? 404
          : 400;

      return res.status(statusCode).json({
        success: false,
        message:
          error.message ||
          "Failed to delete counter",
      });
    }
  }
);

// =====================================================
// EXPORT ROUTER
// =====================================================

module.exports = router;
