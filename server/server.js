import express from "express";
import cors from "cors";
import { createServer } from "http";
import { Server } from "socket.io";
import { pathToFileURL } from "url";
import { randomUUID } from "crypto";
import "dotenv/config";

import { connectDB } from "./db.js";
import { Room } from "./models/Room.js";
import { registerClerkAuth } from "./middleware/clerkAuth.js";
import { createRoomHelpers } from "./services/roomHelpers.js";
import { createLiveKitAccess, isLiveKitConfigured } from "./services/liveKitService.js";
import { registerRoomRoutes } from "./routes/roomRoutes.js";
import { registerRoomSocketHandlers } from "./socket/registerRoomSocketHandlers.js";
import { createAccountRateLimit } from "./middleware/rateLimit.js";
import { initializeRedisInfrastructure } from "./services/redisInfrastructure.js";

const app = express();
const httpServer = createServer(app);

const PORT = process.env.PORT || 5000;
const defaultAllowedOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "https://watch-party-b95g.vercel.app",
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
  maxHttpBufferSize: 16 * 1024,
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
const redisInfrastructure = initializeRedisInfrastructure(io);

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
app.use((req, res, next) => {
  req.requestId = randomUUID();
  res.setHeader("X-Request-Id", req.requestId);
  const startedAt = Date.now();
  res.on("finish", () => {
    const route = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path === "/" ? "/" : "unmatched";
    console.log(JSON.stringify({
      event: "http_request",
      requestId: req.requestId,
      method: req.method,
      route,
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
    }));
  });
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
  }
  next();
});
app.use(express.json({ limit: "16kb" }));
app.use("/api", async (req, res, next) => {
  try {
    await redisInfrastructure.ready;
    next();
  } catch (error) {
    next(error);
  }
});

const { requireClerkAuth, getClerkUserProfile } = registerClerkAuth(app, io, {
  connectDB,
  redisReady: redisInfrastructure.ready,
});

app.use(async (req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (err) {
    next(err);
  }
});

const { getCurrentPlaybackTime, getSanitizedRoom, broadcastRoom, handleHostDeparture, removeParticipantFromRoom } = createRoomHelpers({ Room, io });
const createRoomRateLimit = createAccountRateLimit({ limit: 5, windowMs: 60_000, action: "create-room", redisClient: redisInfrastructure.client });
const joinRoomRateLimit = createAccountRateLimit({ limit: 20, windowMs: 60_000, action: "join-room", redisClient: redisInfrastructure.client });

registerRoomRoutes(app, {
  io,
  Room,
  requireClerkAuth,
  createRoomRateLimit,
  joinRoomRateLimit,
  getClerkUserProfile,
  getSanitizedRoom,
  isLiveKitConfigured,
  createLiveKitAccess,
});
app.get("/readyz", async (req, res) => {
  if (redisInfrastructure.client && !redisInfrastructure.client.isReady) {
    return res.status(503).json({ status: "not_ready", dependency: "redis" });
  }
  res.json({ status: "ready" });
});
registerRoomSocketHandlers(io, {
  Room,
  getCurrentPlaybackTime,
  getSanitizedRoom,
  broadcastRoom,
  handleHostDeparture,
  removeParticipantFromRoom,
  getClerkUserProfile,
  redisClient: redisInfrastructure.client,
});


app.use(function (err, req, res, next) {
  console.error(JSON.stringify({ event: "server_error", requestId: req.requestId, name: err.name || "Error" }));
  if (res.headersSent) return;
  const status = err.name === "VersionError" ? 409 : err.status || 500;
  res.status(status).json({
    success: false,
    message: err.name === "VersionError"
      ? "The room changed while your action was processing. Please try again."
      : status < 500
        ? err.message || "Request could not be completed."
        : "Internal server error",
  });
});

// ─── Bootstrap ────────────────────────────────────────────────────────────────

async function start() {
  await connectDB();
  await redisInfrastructure.ready;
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
