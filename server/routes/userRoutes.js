const express = require("express");

const {
  getUsers,
  getUserById,
  getUserByEmail,
  getStaffByDepartment,
  getAuthenticatedUserProfile,
  createUser,
  updateUser,
  deleteUser,
  createUserDeletionLog,
} = require("../services/userService");

// Import Firebase Authentication from the initialized config.
const { auth } = require("../config/firebase");
const pool = require("../config/mysql");

const router = express.Router();
const { authenticateRequest, authorizeRoles } = require("../middleware/authMiddleware");

// Every user endpoint requires a verified Firebase ID token. Administrative
// operations below add role checks; /profile remains available to its owner.
router.use(authenticateRequest);

async function requireDepartmentStaff(req, res, userId = null, payload = {}) {
  if (req.user.role === "superadmin") return { ...payload };
  if (req.user.role !== "admin" || !req.user.department_id) {
    res.status(403).json({ success: false, message: "You are not authorized to manage staff." });
    return null;
  }
  if (userId) {
    const target = await getUserById(userId);
    if (!target || String(target.department_id) !== String(req.user.department_id)
      || String(target.role).toLowerCase() !== "staff") {
      res.status(403).json({ success: false, message: "You may manage staff only in your department." });
      return null;
    }
  }
  if (payload.department_id && String(payload.department_id) !== String(req.user.department_id)) {
    res.status(403).json({ success: false, message: "Staff must belong to your department." });
    return null;
  }
  if (payload.role_id) {
    const [roles] = await pool.query("SELECT role FROM `role` WHERE role_id = ? LIMIT 1", [payload.role_id]);
    if (!roles.length || String(roles[0].role).toLowerCase() !== "staff") {
      res.status(403).json({ success: false, message: "Admins may assign staff roles only." });
      return null;
    }
  }
  return { ...payload, role: "Staff", department_id: req.user.department_id };
}

/*
|--------------------------------------------------------------------------
| GET ALL USERS
|--------------------------------------------------------------------------
|
| GET /api/users
|
*/

router.get("/", authorizeRoles("admin", "superadmin"), async (req, res) => {
  try {
    const allUsers = await getUsers();
    const users = req.user.role === "superadmin" ? allUsers : allUsers.filter(
      (user) => String(user.department_id) === String(req.user.department_id)
        && String(user.role).toLowerCase() === "staff"
    );

    return res.json({
      success: true,
      data: users,
    });
  } catch (error) {
    console.error("GET USERS ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to retrieve users",
      error: error.message,
    });
  }
});

/*
|--------------------------------------------------------------------------
| GET CURRENT AUTHENTICATED USER PROFILE
|--------------------------------------------------------------------------
|
| GET /api/users/profile
|
| Requires:
| Authorization: Bearer <Firebase ID Token>
|
| IMPORTANT:
| This route MUST be before /:id.
|
*/

router.get("/profile", async (req, res) => {
  try {
    /*
    |--------------------------------------------------------------------------
    | CHECK AUTHORIZATION HEADER
    |--------------------------------------------------------------------------
    */

    const authHeader = req.headers.authorization || "";

    if (!authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Authorization token is required",
      });
    }

    /*
    |--------------------------------------------------------------------------
    | GET FIREBASE ID TOKEN
    |--------------------------------------------------------------------------
    */

    const token = authHeader.substring(7).trim();

    if (!token) {
      return res.status(401).json({
        success: false,
        message: "Authorization token is required",
      });
    }

    /*
    |--------------------------------------------------------------------------
    | VERIFY FIREBASE TOKEN
    |--------------------------------------------------------------------------
    */

const decodedToken = await auth.verifyIdToken(token);

    if (!decodedToken || !decodedToken.uid) {
      return res.status(401).json({
        success: false,
        message: "Invalid authentication token",
      });
    }

    /*
    |--------------------------------------------------------------------------
    | GET APPLICATION USER PROFILE
    |--------------------------------------------------------------------------
    |
    | Firebase Authentication confirms the identity.
    | MySQL provides the application profile.
    |
    */

    const user = await getAuthenticatedUserProfile(
      decodedToken.uid,
      decodedToken.email || null,
      decodedToken.email_verified ?? true
    );

    /*
    |--------------------------------------------------------------------------
    | RETURN PROFILE
    |--------------------------------------------------------------------------
    */

    return res.json({
      success: true,
      data: user,
    });
  } catch (error) {
    console.error("GET CURRENT USER PROFILE ERROR:", error);

    /*
    |--------------------------------------------------------------------------
    | FIREBASE AUTHENTICATION ERRORS
    |--------------------------------------------------------------------------
    */

    if (
      error.code === "auth/id-token-expired" ||
      error.code === "auth/argument-error" ||
      error.code === "auth/invalid-id-token" ||
      error.code === "auth/user-disabled"
    ) {
      return res.status(401).json({
        success: false,
        message: "Authentication token is invalid or expired",
      });
    }

    /*
    |--------------------------------------------------------------------------
    | USER PROFILE NOT FOUND / APPLICATION AUTH ERRORS
    |--------------------------------------------------------------------------
    */

    if (
      error.message &&
      (
        error.message.includes("no application user profile") ||
        error.message.includes("User not found") ||
        error.message.includes("not found")
      )
    ) {
      return res.status(404).json({
        success: false,
        message: error.message,
      });
    }

    /*
    |--------------------------------------------------------------------------
    | OTHER ERRORS
    |--------------------------------------------------------------------------
    */

    return res.status(500).json({
      success: false,
      message: "Failed to retrieve authenticated user profile",
      error: error.message,
    });
  }
});

/*
|--------------------------------------------------------------------------
| GET USER BY EMAIL
|--------------------------------------------------------------------------
|
| GET /api/users/by-email/:email
|
| IMPORTANT:
| This route MUST be before /:id.
|
*/

router.get("/by-email/:email", authorizeRoles("superadmin"), async (req, res) => {
  try {
    const email = decodeURIComponent(req.params.email);

    const user = await getUserByEmail(email);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    return res.json({
      success: true,
      data: user,
    });
  } catch (error) {
    console.error("GET USER BY EMAIL ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to retrieve user",
      error: error.message,
    });
  }
});

/*
|--------------------------------------------------------------------------
| GET STAFF BY DEPARTMENT
|--------------------------------------------------------------------------
|
| GET /api/users/department/:departmentId
|
| Used by Kiosk Management when assigning staff to a terminal.
|
| IMPORTANT:
| This route MUST be before /:id.
|
*/

router.get("/department/:departmentId", authorizeRoles("admin", "superadmin"), async (req, res) => {
  try {
    const { departmentId } = req.params;

    if (!departmentId) {
      return res.status(400).json({
        success: false,
        message: "Department ID is required",
      });
    }
    if (req.user.role === "admin" && String(departmentId) !== String(req.user.department_id)) {
      return res.status(403).json({ success: false, message: "You may view staff only in your department." });
    }

    const staff = await getStaffByDepartment(departmentId);

    return res.json({
      success: true,
      data: staff,
    });
  } catch (error) {
    console.error("GET STAFF BY DEPARTMENT ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to retrieve staff for department",
      error: error.message,
    });
  }
});

/*
|--------------------------------------------------------------------------
| GET USER BY ID
|--------------------------------------------------------------------------
|
| GET /api/users/:id
|
*/

router.get("/:id", authorizeRoles("admin", "superadmin"), async (req, res) => {
  try {
    const user = await getUserById(req.params.id);

    if (req.user.role === "admin" && (!user || String(user.department_id) !== String(req.user.department_id) || String(user.role).toLowerCase() !== "staff")) {
      return res.status(403).json({ success: false, message: "You may view staff only in your department." });
    }

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    return res.json({
      success: true,
      data: user,
    });
  } catch (error) {
    console.error("GET USER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to retrieve user",
      error: error.message,
    });
  }
});

/*
|--------------------------------------------------------------------------
| CREATE USER
|--------------------------------------------------------------------------
|
| POST /api/users
|
*/

router.post("/", authorizeRoles("admin", "superadmin"), async (req, res) => {
  try {
    const payload = await requireDepartmentStaff(req, res, null, req.body || {});
    if (!payload) return;
    // Browser outbox retries carry a stable user ID. Return the existing
    // profile when the original create committed but its response was lost.
    if (req.body?.client_sync_id && req.body?.user_id) {
      const existing = await getUserById(req.body.user_id);
      if (existing) {
        if (req.user.role === "admin" && (String(existing.department_id) !== String(req.user.department_id) || String(existing.role).toLowerCase() !== "staff")) {
          return res.status(403).json({ success: false, message: "You may manage staff only in your department." });
        }
        return res.json({ success: true, message: "User was already created.", data: existing });
      }
    }

    const user = await createUser(payload);

    return res.status(201).json({
      success: true,
      message: "User created successfully",
      data: user,
    });
  } catch (error) {
    console.error("CREATE USER ERROR:", error);

    const message =
      error.message ||
      "Failed to create user";

    if (
      message.toLowerCase().includes("already exists") ||
      message.toLowerCase().includes("duplicate")
    ) {
      return res.status(409).json({
        success: false,
        message,
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to create user",
      error: message,
    });
  }
});

/*
|--------------------------------------------------------------------------
| UPDATE USER
|--------------------------------------------------------------------------
|
| PUT /api/users/:id
|
*/

router.put("/:id", authorizeRoles("admin", "superadmin"), async (req, res) => {
  try {
    const payload = await requireDepartmentStaff(req, res, req.params.id, req.body || {});
    if (!payload) return;
    const user = await updateUser(
      req.params.id,
      payload
    );

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    return res.json({
      success: true,
      message: "User updated successfully",
      data: user,
    });
  } catch (error) {
    console.error("UPDATE USER ERROR:", error);

    const message =
      error.message ||
      "Failed to update user";

    if (
      message.toLowerCase().includes("already exists") ||
      message.toLowerCase().includes("duplicate")
    ) {
      return res.status(409).json({
        success: false,
        message,
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to update user",
      error: message,
    });
  }
});

/*
|--------------------------------------------------------------------------
| DELETE USER
|--------------------------------------------------------------------------
|
| DELETE /api/users/:id
|
*/

router.delete("/:id", authorizeRoles("admin", "superadmin"), async (req, res) => {
  try {
    const userId = req.params.id;

    /*
    |--------------------------------------------------------------------------
    | GET USER FIRST
    |--------------------------------------------------------------------------
    */

    const user = await getUserById(userId);

    if (req.user.role === "admin" && (!user || String(user.department_id) !== String(req.user.department_id) || String(user.role).toLowerCase() !== "staff")) {
      return res.status(403).json({ success: false, message: "You may delete staff only in your department." });
    }

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    /*
    |--------------------------------------------------------------------------
    | GET DELETION INFORMATION
    |--------------------------------------------------------------------------
    */

    const reason =
      req.body?.deletion_reason ||
      req.body?.reason ||
      "";

    const deletedBy = `${req.user.first_name || ""} ${req.user.last_name || ""}`.trim() || req.user.email || req.user.role;

    /*
    |--------------------------------------------------------------------------
    | SAVE DELETION LOG
    |--------------------------------------------------------------------------
    */

    await createUserDeletionLog({
      userId,
      userData: user,
      reason,
      deletedBy,
    });

    /*
    |--------------------------------------------------------------------------
    | DELETE USER
    |--------------------------------------------------------------------------
    */

    const deleted = await deleteUser(userId);

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: "User could not be deleted",
      });
    }

    return res.json({
      success: true,
      message: "User deleted successfully",
    });
  } catch (error) {
    console.error("DELETE USER ERROR:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to delete user",
      error: error.message,
    });
  }
});

/*
|--------------------------------------------------------------------------
| EXPORT ROUTER
|--------------------------------------------------------------------------
*/

module.exports = router;
