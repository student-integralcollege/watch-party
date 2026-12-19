import { incrementRateLimitCounter } from "../services/redisRateLimit.js";

export function createAccountRateLimit({ limit, windowMs, action, redisClient = null }) {
  const attemptsByAccount = new Map();

  return async function accountRateLimit(req, res, next) {
    const now = Date.now();
    const accountId = req.clerkUserId || req.ip || "unknown";
    const key = `${action}:${accountId}`;

    if (redisClient) {
      if (!redisClient.isReady) {
        return res.status(503).json({
          success: false,
          message: "Room actions are temporarily unavailable. Please try again shortly.",
        });
      }
      try {
        const redisKey = `watchparty:rate:${key}:${Math.floor(now / windowMs)}`;
        const count = await incrementRateLimitCounter(redisClient, redisKey, windowMs);
        if (count > limit) {
          res.set("Retry-After", String(Math.ceil(windowMs / 1000)));
          return res.status(429).json({
            success: false,
            message: "Too many attempts. Please wait a moment and try again.",
          });
        }
        return next();
      } catch (error) {
        console.error("[Rate limit store]", error.message);
        return res.status(503).json({
          success: false,
          message: "Room actions are temporarily unavailable. Please try again shortly.",
        });
      }
    }

    const recentAttempts = (attemptsByAccount.get(key) || []).filter(
      (timestamp) => timestamp > now - windowMs
    );

    if (recentAttempts.length >= limit) {
      res.set("Retry-After", String(Math.ceil(windowMs / 1000)));
      return res.status(429).json({
        success: false,
        message: "Too many attempts. Please wait a moment and try again.",
      });
    }

    recentAttempts.push(now);
    attemptsByAccount.set(key, recentAttempts);
    if (attemptsByAccount.size > 10000) {
      for (const [storedKey, timestamps] of attemptsByAccount) {
        if (!timestamps.some((timestamp) => timestamp > now - windowMs)) {
          attemptsByAccount.delete(storedKey);
        }
      }
    }
    next();
  };
}
