import { randomUUID } from "crypto";

export function createRoomHelpers({ Room, io }) {
  // ─── Helpers ──────────────────────────────────────────────────────────────────

  function getCurrentPlaybackTime(room) {
    if (room.playback.playbackState === "playing") {
      const elapsedSeconds = (Date.now() - room.playback.lastUpdated) / 1000;
      return Math.max(0, room.playback.currentTime + elapsedSeconds);
    }
    return Math.max(0, room.playback.currentTime);
  }

  function getSanitizedRoom(room) {
    return {
      roomId: room.roomId,
      hostId: room.hostId,
      participants: room.participants.map((p) => ({
        id: p.id,
        clerkUserId: p.clerkUserId || p.id,
        username: p.username,
        imageUrl: p.imageUrl || "",
        role: p.role,
        connected: p.connected,
        joinedAt: p.joinedAt,
      })),
      videoId: room.playback.videoId,
      playbackState: room.playback.playbackState,
      currentTime: getCurrentPlaybackTime(room),
      requests: room.requests,
      messages: room.messages.slice(-60),
    };
  }

  async function broadcastRoom(roomId, roomSnapshot = null) {
    const room = roomSnapshot || await Room.findOne({ roomId });
    if (room) {
      io.to(roomId).emit("room_updated", getSanitizedRoom(room));
    }
  }

  async function handleHostDeparture(room) {
    const currentHost = room.participants.find(
      (p) => p.id === room.hostId && p.connected
    );
    if (currentHost) return;

    const candidates = room.participants.filter(
      (p) => p.id !== room.hostId && p.connected
    );
    const fallbackCandidates = room.participants.filter(
      (p) => p.id !== room.hostId
    );

    const nextHost =
      candidates.find((p) => p.role === "moderator") ||
      candidates[0] ||
      fallbackCandidates.find((p) => p.role === "moderator") ||
      fallbackCandidates[0];

    if (nextHost) {
      nextHost.role = "host";
      room.hostId = nextHost.id;
      console.log(
        `[Room ${room.roomId}] Host reassigned to ${nextHost.username} (${nextHost.id})`
      );

      const systemMsg = {
        id: randomUUID(),
        senderId: "system",
        senderName: "System",
        senderRole: "system",
        text: `${nextHost.username} is now the host.`,
        timestamp: Date.now(),
      };
      room.messages.push(systemMsg);
      io.to(room.roomId).emit("new_message", systemMsg);
    }
  }

  async function removeParticipantFromRoom(room, participantId, reason = "left") {
    const participant = room.participants.find((p) => p.id === participantId);
    if (!participant) return;

    room.participants = room.participants.filter((p) => p.id !== participantId);
    room.requests = room.requests.filter((r) => r.participantId !== participantId);
    console.log(`[Room ${room.roomId}] ${participant.username} ${reason}`);

    if (room.participants.length === 0) {
      // Keep in DB for TTL cleanup (24h), just log it
      console.log(`[Room ${room.roomId}] Empty room — will expire automatically via TTL.`);
      await room.save();
      return;
    }

    if (room.hostId === participantId) {
      await handleHostDeparture(room);
    }

    if (reason !== "kicked") {
      const systemMsg = {
        id: randomUUID(),
        senderId: "system",
        senderName: "System",
        senderRole: "system",
        text: `${participant.username} left the room.`,
        timestamp: Date.now(),
      };
      room.messages.push(systemMsg);
      io.to(room.roomId).emit("new_message", systemMsg);
    }

    room.lastActivityAt = new Date();
    await room.save();
    await broadcastRoom(room.roomId, room);
  }

  return {
    getCurrentPlaybackTime,
    getSanitizedRoom,
    broadcastRoom,
    handleHostDeparture,
    removeParticipantFromRoom,
  };
}
