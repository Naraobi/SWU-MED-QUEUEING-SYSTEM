
const { Server } = require("socket.io");
const { getAuth } = require("firebase-admin/auth");
const { getUserByFirebaseUid } = require("./userService");
const pool = require("../config/mysql");

let io = null;

const allowedOrigins = require("../config/corsOrigins");

// Initialize Socket.IO server
function initializeSocket(server) {
  io = new Server(server, {
    cors: {
      origin: allowedOrigins,
      methods: ["GET", "POST"],
      credentials: true,
    },
  });

  io.use(async (socket, next) => {
    try {
      const token = String(socket.handshake.auth?.token || "").trim();
      if (!token) return next(new Error("Authentication required"));
      const decoded = await getAuth().verifyIdToken(token, true);
      const user = await getUserByFirebaseUid(decoded.uid);
      const status = String(user?.status || "").trim().toLowerCase();
      const role = String(user?.role || "").trim().toLowerCase();
      if (!user || ["inactive", "deactivated", "disabled"].includes(status)) {
        return next(new Error("Active application account required"));
      }
      if (!["staff", "admin", "superadmin"].includes(role)) {
        return next(new Error("Queue access is not authorized"));
      }
      socket.data.user = user;
      next();
    } catch {
      next(new Error("Invalid or expired authentication token"));
    }
  });

  // Handle client connections
  io.on("connection", (socket) => {
    console.log(`WebSocket client connected: ${socket.id}`);

    // Join department-specific room
    socket.on("join-department", async (departmentPrefix) => {
      if (!departmentPrefix) {
        return;
      }

      try {
        const user = socket.data.user;
        const role = String(user?.role || "").trim().toLowerCase();
        const [departments] = await pool.query(
          "SELECT department_id FROM department WHERE prefix = ? LIMIT 1",
          [departmentPrefix]
        );
        const departmentId = departments[0]?.department_id;
        if (!departmentId) return socket.emit("JOIN_ERROR", { message: "Department not found." });
        if (role !== "superadmin" && String(user.department_id || "") !== String(departmentId)) {
          return socket.emit("JOIN_ERROR", { message: "You may subscribe only to your department." });
        }

        const room = `department:${departmentPrefix}`;

        await socket.join(room);

        console.log(`Socket ${socket.id} joined ${room}`);
      } catch (error) {
        console.error("Socket department authorization failed:", error.message);
        socket.emit("JOIN_ERROR", { message: "Unable to join department updates." });
      }
    });

    // Handle client disconnection
    socket.on("disconnect", () => {
      console.log(`WebSocket client disconnected: ${socket.id}`);
    });
  });

  console.log("WebSocket server initialized.");

  return io;
}

// Get Socket.IO instance
function getIO() {
  if (!io) {
    throw new Error("WebSocket server has not been initialized.");
  }

  return io;
}

// Emit queue updates to a specific department
function emitQueueUpdated(departmentPrefix, payload = {}) {
  if (!io || !departmentPrefix) {
    return;
  }

  io.to(`department:${departmentPrefix}`).emit("QUEUE_UPDATED", {
    departmentPrefix,
    ...payload,
    timestamp: new Date().toISOString(),
  });
}

// Export functions
module.exports = {
  initializeSocket,
  getIO,
  emitQueueUpdated,
};
