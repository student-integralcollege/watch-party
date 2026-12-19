import { createAdapter } from "@socket.io/redis-adapter";
import { createClient } from "redis";

export function initializeRedisInfrastructure(io) {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) {
    console.warn("[Redis] REDIS_URL is not set. Realtime broadcasts and rate limits are local to this process.");
    return { ready: Promise.resolve(null), client: null };
  }

  const publisher = createClient({ url: redisUrl });
  const subscriber = publisher.duplicate();
  publisher.on("error", (error) => console.error("[Redis publisher]", error.message));
  subscriber.on("error", (error) => console.error("[Redis subscriber]", error.message));

  const ready = Promise.all([publisher.connect(), subscriber.connect()]).then(() => {
    io.adapter(createAdapter(publisher, subscriber));
    console.log("[Redis] Shared Socket.IO adapter and rate limit store are ready.");
    return publisher;
  });
  ready.catch(() => {});

  return { ready, client: publisher };
}
