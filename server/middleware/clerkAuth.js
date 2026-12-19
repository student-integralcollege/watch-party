import { clerkMiddleware, clerkClient, getAuth, verifyToken } from "@clerk/express";

export function registerClerkAuth(app, io, { connectDB, redisReady = Promise.resolve() }) {
  function hasConfiguredClerkKey() {
    const key = process.env.CLERK_SECRET_KEY?.trim();
    return Boolean(key && !key.includes("replace_with_your") && !key.includes("..."));
  }

  function hasConfiguredPublishableKey() {
    const key = process.env.CLERK_PUBLISHABLE_KEY?.trim();
    return Boolean(
      key &&
        key.startsWith("pk_") &&
        !key.includes("replace_with_your") &&
        !key.includes("...")
    );
  }

  if (hasConfiguredClerkKey() && hasConfiguredPublishableKey()) {
    const middleware = clerkMiddleware();
    app.use("/api", (req, res, next) => {
      middleware(req, res, (err) => {
        if (err) {
          console.warn("[Clerk Middleware Warning]", err?.message || err);
          return next();
        }
        next();
      });
    });
  }

  async function requireClerkAuth(req, res, next) {
    if (!hasConfiguredClerkKey()) {
      return res.status(500).json({
        success: false,
        message: "Server misconfigured: add your CLERK_SECRET_KEY to server/.env.",
      });
    }

    if (hasConfiguredPublishableKey() && typeof req.auth === "function") {
      const auth = getAuth(req);
      if (auth?.userId) {
        req.clerkUserId = auth.userId;
        return next();
      }
    }

    const authHeader = req.headers.authorization || "";
    const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    const token = bearerMatch?.[1]?.trim();

    if (!token) {
      return res.status(401).json({
        success: false,
        message: "Authentication required. Please sign in.",
      });
    }

    try {
      const payload = await verifyToken(token, {
        secretKey: process.env.CLERK_SECRET_KEY,
      });
      if (!payload?.sub) {
        return res.status(401).json({
          success: false,
          message: "Authentication required. Please sign in.",
        });
      }

      req.clerkUserId = payload.sub;
      next();
    } catch {
      return res.status(401).json({
        success: false,
        message: "Authentication required. Invalid or expired session.",
      });
    }
  }

  async function getClerkUserProfile(userId, fallbackUsername) {
    try {
      const user = await clerkClient.users.getUser(userId);
      const derivedName =
        user.fullName ||
        user.username ||
        user.firstName ||
        user.emailAddresses?.[0]?.emailAddress?.split("@")[0] ||
        "User";
      return {
        username: fallbackUsername || derivedName,
        imageUrl: user.imageUrl || "",
      };
    } catch {
      return {
        username: fallbackUsername || "User",
        imageUrl: "",
      };
    }
  }

  io.use(async (socket, next) => {
    try {
      await redisReady;
    } catch (err) {
      console.error(JSON.stringify({ event: "socket_infrastructure_error", name: err?.name || "Error" }));
      return next(new Error("Room service temporarily unavailable"));
    }

    try {
      await connectDB();
      if (!hasConfiguredClerkKey()) {
        return next(new Error("Server misconfigured: missing CLERK_SECRET_KEY"));
      }

      const token = socket.handshake.auth?.token;
      if (!token) {
        return next(new Error("Unauthorized: missing authentication token"));
      }

      const payload = await verifyToken(token, {
        secretKey: process.env.CLERK_SECRET_KEY,
      });
      if (!payload?.sub) {
        return next(new Error("Unauthorized: invalid token"));
      }

      socket.data.clerkUserId = payload.sub;
      next();
    } catch (err) {
      console.error("[Socket Auth Error]", err?.message || err);
      next(new Error("Unauthorized: invalid or expired session"));
    }
  });

  return { requireClerkAuth, getClerkUserProfile };
}
