import express from "express";
import cors from "cors";
import { createServer } from "http";
import { Server } from "socket.io";
import { pathToFileURL } from "url";
import "dotenv/config";

import { connectDB } from "./db.js";
import { Room } from "./models/Room.js";
import { registerClerkAuth } from "./middleware/clerkAuth.js";
import { createRoomHelpers } from "./services/roomHelpers.js";
import { registerRoomRoutes } from "./routes/roomRoutes.js";
import { registerRoomSocketHandlers } from "./socket/registerRoomSocketHandlers.js";

const app = express();
const httpServer = createServer(app);

const PORT = process.env.PORT || 5000;
const defaultAllowedOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "https://watch-party-nine-pied.vercel.app",
];

function normalizeOrigin(origin) {
  return typeof origin === "string" ? origin.trim().replace(/\/+$/, "") : "";
}

const envAllowedOrigins = process.env.CLIENT_ORIGIN
  ? process.env.CLIENT_ORIGIN.split(",")
      .map((o) => normalizeOrigin(o))
      .filter(Boolean)
  : [];

const allowedOrigins = Array.from(
  new Set([...defaultAllowedOrigins, ...envAllowedOrigins])
);

function isOriginAllowed(origin) {
  if (!origin) return true;
  return allowedOrigins.includes(normalizeOrigin(origin));
}

const io = new Server(httpServer, {
  cors: {
    origin: (origin, callback) => {
      if (isOriginAllowed(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Origin is not allowed by CORS"));
    },
    methods: ["GET", "POST"],
    credentials: true,
  },
});

const corsOptions = {
  origin: (origin, callback) => {
    if (isOriginAllowed(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true,
};

app.use(cors(corsOptions));
app.use(express.json());

const { requireClerkAuth, getClerkUserProfile } = registerClerkAuth(app, io, { connectDB });

// Keep one MongoDB connection available for HTTP and Socket.IO requests.
app.use(async (req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (err) {
    next(err);
  }
});

const {
  getCurrentPlaybackTime,
  getSanitizedRoom,
  broadcastRoom,
  handleHostDeparture,
  removeParticipantFromRoom,
} = createRoomHelpers({ Room, io });

registerRoomRoutes(app, {
  io,
  Room,
  requireClerkAuth,
  getClerkUserProfile,
  getSanitizedRoom,
});
registerRoomSocketHandlers(io, {
  Room,
  getCurrentPlaybackTime,
  getSanitizedRoom,
  broadcastRoom,
  handleHostDeparture,
  removeParticipantFromRoom,
});

// ─── Global JSON Error Handler ────────────────────────────────────────────────
// 4-param signature required by Express to identify this as an error handler.
// Returns JSON so the client never sees an HTML 500 page.
// eslint-disable-next-line no-unused-vars

app.use(function (err, req, res, next) {
  console.error("[Server Error]", err.message || err);
  if (res.headersSent) return;
  res.status(err.status || 500).json({
    success: false,
    message: err.message || "Internal server error",
  });
});

// ─── Bootstrap ────────────────────────────────────────────────────────────────

async function start() {
  await connectDB();
  httpServer.listen(PORT, () => {
    console.log(`WatchParty server listening on port ${PORT}`);
  });
}

// Vercel imports the server as a Function and manages its lifecycle. Only
// start listening directly when this file is run with `npm start` locally.
export default httpServer;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch((err) => {
    console.error("[Startup] Server could not start:", err?.stack || err);
    process.exitCode = 1;
  });
}
