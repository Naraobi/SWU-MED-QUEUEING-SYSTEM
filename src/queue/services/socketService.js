
import { io } from "socket.io-client";
import { onIdTokenChanged } from "firebase/auth";
import { auth } from "../../firebase";
import { API_BASE_URL } from "./apiBase";

const SOCKET_URL = API_BASE_URL;

const socket = io(SOCKET_URL, {
  autoConnect: false,
});

let authGeneration = 0;
onIdTokenChanged(auth, async (user) => {
  const generation = ++authGeneration;
  if (!user) {
    socket.auth = {};
    socket.disconnect();
    return;
  }
  try {
    const token = await user.getIdToken();
    if (generation !== authGeneration) return;
    socket.auth = { token };
    if (socket.connected) socket.disconnect();
    socket.connect();
  } catch (error) {
    console.error("Could not authenticate queue socket:", error);
    socket.auth = {};
    socket.disconnect();
  }
});

console.log("SOCKET SERVICE LOADED:", SOCKET_URL);

socket.on("connect", () => {
  console.log("WebSocket connected:", socket.id);
});

socket.on("disconnect", (reason) => {
  console.log("WebSocket disconnected:", reason);
});

export function connectSocket() {
  if (auth.currentUser && !socket.connected) {
    socket.connect();
  }

  return socket;
}

export function disconnectSocket() {
  if (socket.connected) {
    socket.disconnect();
  }
}

export function joinDepartment(departmentPrefix) {
  if (!departmentPrefix) {
    return;
  }

  socket.emit("join-department", departmentPrefix);
}

export function onQueueUpdated(callback) {
  socket.on("QUEUE_UPDATED", callback);

  return () => {
    socket.off("QUEUE_UPDATED", callback);
  };
}

export default socket;
