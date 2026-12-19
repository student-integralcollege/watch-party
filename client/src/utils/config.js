export const BACKEND_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:5000";
export const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || BACKEND_URL;
export const SOCKET_TRANSPORTS = (import.meta.env.VITE_SOCKET_TRANSPORTS || "websocket,polling")
  .split(",")
  .map((transport) => transport.trim())
  .filter((transport) => transport === "websocket" || transport === "polling");
