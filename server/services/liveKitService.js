import { randomUUID } from "crypto";
import { AccessToken, TrackSource } from "livekit-server-sdk";

export function isLiveKitConfigured() {
  return Boolean(
    process.env.LIVEKIT_API_KEY?.trim() &&
      process.env.LIVEKIT_API_SECRET?.trim() &&
      process.env.LIVEKIT_URL?.trim()
  );
}

export async function createLiveKitAccess({ roomName, participantName }) {
  const apiKey = process.env.LIVEKIT_API_KEY?.trim();
  const apiSecret = process.env.LIVEKIT_API_SECRET?.trim();
  const serverUrl = process.env.LIVEKIT_URL?.trim();

  if (!apiKey || !apiSecret || !serverUrl) {
    throw new Error("LiveKit calling is not configured on the server.");
  }

  const accessToken = new AccessToken(apiKey, apiSecret, {
    identity: randomUUID(),
    name: participantName,
    ttl: "10m",
  });

  accessToken.addGrant({
    room: roomName,
    roomJoin: true,
    canPublish: true,
    canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
    canPublishData: false,
    canSubscribe: true,
  });

  return {
    serverUrl,
    token: await accessToken.toJwt(),
    roomName,
  };
}
