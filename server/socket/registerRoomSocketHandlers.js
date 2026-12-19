import { randomUUID } from "crypto";
import { incrementRateLimitCounter } from "../services/redisRateLimit.js";

async function findPlaybackRoom(Room, roomId, participantId) {
  return Room.findOne({ roomId })
    .select("roomId playback lastActivityAt participants.id participants.role")
    .then((room) => {
      if (!room) return null;
      const participant = room.participants.find((member) => member.id === participantId);
      if (!participant || !["host", "moderator"].includes(participant.role)) return null;
      return room;
    });
}

export function registerRoomSocketHandlers(io, {
  Room,
  getCurrentPlaybackTime,
  getSanitizedRoom,
  broadcastRoom,
  handleHostDeparture,
  removeParticipantFromRoom,
  getClerkUserProfile,
  redisClient,
}) {
  // ─── SOCKET.IO ────────────────────────────────────────────────────────────────

  io.on("connection", (socket) => {
    console.log(`[Socket Connected] Socket ID: ${socket.id}`);

    const eventTimes = new Map();
    socket.use((packet, next) => {
      const now = Date.now();
      const incomingEvent = packet[0];
      const eventName = ["send_message", "request_action", "seek"].includes(incomingEvent)
        ? incomingEvent
        : "other";
      const limit = eventName === "send_message" ? 6 : eventName === "request_action" ? 10 : eventName === "seek" ? 12 : 60;
      const windowMs = eventName === "request_action" ? 60000 : 10000;
      if (redisClient) {
        if (!redisClient.isReady) {
          socket.emit("room_error", "Room actions are temporarily unavailable. Please try again shortly.");
          return;
        }
        const accountId = socket.data.clerkUserId || socket.id;
        const key = `watchparty:socket-rate:${accountId}:${eventName}:${Math.floor(now / windowMs)}`;
        incrementRateLimitCounter(redisClient, key, windowMs)
          .then((count) => {
            if (count > limit) {
              socket.emit("room_error", "You are sending actions too quickly. Please wait a moment.");
              return;
            }
            next();
          })
          .catch((error) => {
            console.error("[Socket rate limit store]", error.message);
            socket.emit("room_error", "Room actions are temporarily unavailable. Please try again shortly.");
          });
        return;
      }
      const recentTimes = (eventTimes.get(eventName) || []).filter(
        (timestamp) => timestamp > now - windowMs
      );
      if (recentTimes.length >= limit) {
        socket.emit("room_error", "You are sending actions too quickly. Please wait a moment.");
        return;
      }
      recentTimes.push(now);
      eventTimes.set(eventName, recentTimes);
      next();
    });

    // Socket.IO does not handle rejected promises returned by async listeners.
    // A transient MongoDB/network failure in any handler would otherwise crash Node.
    const originalOn = socket.on.bind(socket);
    socket.on = (eventName, listener, ...args) => {
      if (listener?.constructor?.name === "AsyncFunction") {
        const asyncListener = listener;
        listener = (...listenerArgs) => {
          Promise.resolve()
            .then(() => asyncListener(...listenerArgs))
            .catch((err) => {
              console.error(JSON.stringify({
                event: "socket_error",
                socketEvent: eventName,
                name: err?.name || "Error",
                code: err?.code || null,
              }));
              if (eventName !== "disconnect" && socket.connected) {
                socket.emit(
                  "room_error",
                  err?.name === "VersionError"
                    ? "The room changed while your action was processing. Please try again."
                    : "A temporary server or database error occurred. Please try again."
                );
              }
            });
        };
      }
      return originalOn(eventName, listener, ...args);
    };

    // 1. JOIN ROOM
    socket.on("join_room", async ({ roomId, username }) => {
      roomId = roomId?.toLowerCase().trim();
      if (!/^(?:[a-f0-9]{8}|[a-f0-9]{24})$/.test(roomId || "")) {
        socket.emit("room_error", "Invalid room code.");
        return;
      }
      const participantId = socket.data.clerkUserId;
      if (!participantId) {
        socket.emit("room_error", "Authentication required.");
        socket.disconnect();
        return;
      }

      const room = await Room.findOne({ roomId });

      if (!room) {
        socket.emit("room_error", "Room not found. Please verify your room code.");
        return;
      }

      if (room.kickedParticipantIds.includes(participantId)) {
        socket.emit("kicked", "You were removed from this room by the host.");
        socket.disconnect();
        return;
      }

      let participant = room.participants.find(
        (p) => p.id === participantId || p.clerkUserId === participantId
      );

      if (!participant) {
        if (room.participants.length >= 50) {
          socket.emit("room_error", "This room has reached its participant limit.");
          return;
        }
        if (typeof username === "string" && username.trim().length > 40) {
          socket.emit("room_error", "Display names must be 40 characters or fewer.");
          return;
        }
        const profile = await getClerkUserProfile(participantId, username?.trim());
        const isHostFallback =
          room.participants.length === 0 || room.hostId === participantId;
        participant = {
          id: participantId,
          clerkUserId: participantId,
          username: profile.username || "Guest",
          imageUrl: profile.imageUrl,
          role: isHostFallback ? "host" : "participant",
          socketId: socket.id,
          connected: true,
          joinedAt: Date.now(),
        };
        room.participants.push(participant);
        if (isHostFallback) room.hostId = participant.id;
        console.log(
          `[Room ${roomId}] Restored participant ${participant.username} (${participant.role})`
        );
      }

      socket.join(roomId);
      socket.data.roomId = roomId;
      socket.data.participantId = participant.id;

      participant.socketId = socket.id;
      participant.connected = true;
      participant.connectionVersion = (participant.connectionVersion || 0) + 1;
      room.lastActivityAt = new Date();
      await room.save();

      socket.emit("playback_sync", {
        videoId: room.playback.videoId,
        playbackState: room.playback.playbackState,
        currentTime: getCurrentPlaybackTime(room),
        action: "sync",
        serverTimestamp: Date.now(),
      });

      socket.emit("room_joined", getSanitizedRoom(room));
      await broadcastRoom(roomId, room);

      console.log(
        `[Room ${roomId}] ${participant.username} (${participant.role}) active on socket ${socket.id}`
      );
    });

    // 2. PLAY (Host / Moderator only)
    socket.on("play", async ({ currentTime } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return socket.emit("room_error", "You are not connected to an active room.");

      const room = await findPlaybackRoom(Room, roomId, participantId);
      if (!room) return socket.emit("room_error", "Only the host or moderators can directly play. Use 'Request Play'.");

      const time =
        typeof currentTime === "number" && Number.isFinite(currentTime) && currentTime >= 0 && currentTime <= 86400
          ? currentTime
          : getCurrentPlaybackTime(room);

      room.playback.currentTime = time;
      room.playback.playbackState = "playing";
      room.playback.lastUpdated = Date.now();
      room.lastActivityAt = new Date();
      await room.save();

      io.to(roomId).emit("playback_sync", {
        videoId: room.playback.videoId,
        playbackState: "playing",
        currentTime: time,
        action: "play",
        serverTimestamp: Date.now(),
      });
    });

    // 3. PAUSE (Host / Moderator only)
    socket.on("pause", async ({ currentTime } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return socket.emit("room_error", "You are not connected to an active room.");

      const room = await findPlaybackRoom(Room, roomId, participantId);
      if (!room) return socket.emit("room_error", "Only the host or moderators can directly pause. Use 'Request Pause'.");

      const time =
        typeof currentTime === "number" && Number.isFinite(currentTime) && currentTime >= 0 && currentTime <= 86400
          ? currentTime
          : getCurrentPlaybackTime(room);

      room.playback.currentTime = time;
      room.playback.playbackState = "paused";
      room.playback.lastUpdated = Date.now();
      room.lastActivityAt = new Date();
      await room.save();

      io.to(roomId).emit("playback_sync", {
        videoId: room.playback.videoId,
        playbackState: "paused",
        currentTime: time,
        action: "pause",
        serverTimestamp: Date.now(),
      });
    });

    // 4. SEEK (Host / Moderator only)
    socket.on("seek", async ({ currentTime } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return socket.emit("room_error", "You are not connected to an active room.");

      const room = await findPlaybackRoom(Room, roomId, participantId);
      if (!room) return socket.emit("room_error", "Only the host or moderators can directly seek. Use 'Request Seek'.");

      const time = Number(currentTime);
      if (!Number.isFinite(time) || time < 0 || time > 86400) return;

      room.playback.currentTime = time;
      room.playback.lastUpdated = Date.now();
      room.lastActivityAt = new Date();
      await room.save();

      io.to(roomId).emit("playback_sync", {
        videoId: room.playback.videoId,
        playbackState: room.playback.playbackState,
        currentTime: time,
        action: "seek",
        serverTimestamp: Date.now(),
      });
    });

    // 5. CHANGE VIDEO (Host / Moderator only)
    socket.on("change_video", async ({ videoId } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return socket.emit("room_error", "You are not connected to an active room.");

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;

      if (participant.role !== "host" && participant.role !== "moderator") {
        return socket.emit("room_error", "Only the host or moderators can directly change videos. Use 'Request Video Change'.");
      }

      if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId || "")) {
        return socket.emit("room_error", "Invalid YouTube video ID format.");
      }

      room.playback.videoId = videoId;
      room.playback.currentTime = 0;
      room.playback.playbackState = "paused";
      room.playback.lastUpdated = Date.now();
      room.lastActivityAt = new Date();

      console.log(`[Room ${roomId}] Video changed to ${videoId} by ${participant.username}`);

      const msg = {
        id: randomUUID(),
        senderId: "system",
        senderName: "System",
        senderRole: "system",
        text: `${participant.username} loaded a new video.`,
        timestamp: Date.now(),
      };
      room.messages.push(msg);
      await room.save();

      io.to(roomId).emit("playback_sync", {
        videoId,
        playbackState: "paused",
        currentTime: 0,
        action: "change_video",
        serverTimestamp: Date.now(),
      });
      io.to(roomId).emit("new_message", msg);
    });

    // 6. REQUEST ACTION (Participant → asks host/moderator)
    socket.on("request_action", async ({ action, videoId, currentTime, note } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return socket.emit("room_error", "You are not connected to an active room.");

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;

      const validActions = ["play", "pause", "seek", "change_video"];
      if (!validActions.includes(action)) {
        return socket.emit("room_error", "Invalid action request.");
      }

      if (action === "change_video" && !/^[a-zA-Z0-9_-]{11}$/.test(videoId || "")) {
        return socket.emit("room_error", "A valid 11-character YouTube video ID is required.");
      }

      if (action === "seek" && (typeof currentTime !== "number" || !Number.isFinite(currentTime) || currentTime < 0 || currentTime > 86400)) {
        return socket.emit("room_error", "A valid seek timestamp is required.");
      }

      const existing = room.requests.find(
        (r) => r.participantId === participantId && r.action === action && r.status === "pending"
      );
      if (existing) {
        return socket.emit("room_error", `You already have a pending '${action}' request.`);
      }
      if (room.requests.length >= 25) {
        return socket.emit("room_error", "This room has too many pending requests. Please try again later.");
      }

      const request = {
        id: randomUUID(),
        participantId,
        username: participant.username,
        action,
        videoId: videoId || null,
          currentTime: typeof currentTime === "number" && Number.isFinite(currentTime) ? Math.min(86400, Math.max(0, currentTime)) : null,
        note: note ? String(note).slice(0, 100).trim() : "",
        createdAt: Date.now(),
        status: "pending",
      };

      room.requests.push(request);
      room.lastActivityAt = new Date();
      await room.save();

      console.log(`[Room ${roomId}] Request added by ${participant.username}: ${action}`);
      io.to(roomId).emit("new_approval_request", request);
      await broadcastRoom(roomId, room);
      socket.emit("request_submitted", { requestId: request.id, action });
    });

    // 7. APPROVE REQUEST (Host / Moderator only)
    socket.on("approve_request", async ({ requestId } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return;

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;

      if (participant.role !== "host" && participant.role !== "moderator") {
        return socket.emit("room_error", "Unauthorized: only hosts and moderators can approve requests.");
      }

      const requestIndex = room.requests.findIndex(
        (r) => r.id === requestId && r.status === "pending"
      );
      if (requestIndex === -1) {
        return socket.emit("room_error", "Request not found or already handled.");
      }

      const request = room.requests[requestIndex];
      request.status = "approved";

      if (request.action === "play") {
        const time = typeof request.currentTime === "number" ? request.currentTime : getCurrentPlaybackTime(room);
        room.playback.currentTime = time;
        room.playback.playbackState = "playing";
        room.playback.lastUpdated = Date.now();
        io.to(roomId).emit("playback_sync", { videoId: room.playback.videoId, playbackState: "playing", currentTime: time, action: "play", serverTimestamp: Date.now() });
      } else if (request.action === "pause") {
        const time = typeof request.currentTime === "number" ? request.currentTime : getCurrentPlaybackTime(room);
        room.playback.currentTime = time;
        room.playback.playbackState = "paused";
        room.playback.lastUpdated = Date.now();
        io.to(roomId).emit("playback_sync", { videoId: room.playback.videoId, playbackState: "paused", currentTime: time, action: "pause", serverTimestamp: Date.now() });
      } else if (request.action === "seek") {
        const time = Math.max(0, Number(request.currentTime) || 0);
        room.playback.currentTime = time;
        room.playback.lastUpdated = Date.now();
        io.to(roomId).emit("playback_sync", { videoId: room.playback.videoId, playbackState: room.playback.playbackState, currentTime: time, action: "seek", serverTimestamp: Date.now() });
      } else if (request.action === "change_video") {
        room.playback.videoId = request.videoId;
        room.playback.currentTime = 0;
        room.playback.playbackState = "paused";
        room.playback.lastUpdated = Date.now();
        io.to(roomId).emit("playback_sync", { videoId: request.videoId, playbackState: "paused", currentTime: 0, action: "change_video", serverTimestamp: Date.now() });
      }

      room.requests.splice(requestIndex, 1);
      room.lastActivityAt = new Date();

      const systemMsg = {
        id: randomUUID(),
        senderId: "system",
        senderName: "System",
        senderRole: "system",
        text: `${participant.username} approved ${request.username}'s '${request.action}' request.`,
        timestamp: Date.now(),
      };
      room.messages.push(systemMsg);
      await room.save();

      io.to(roomId).emit("request_handled", {
        requestId: request.id,
        participantId: request.participantId,
        username: request.username,
        action: request.action,
        status: "approved",
        handledBy: participant.username,
      });
      io.to(roomId).emit("new_message", systemMsg);
      await broadcastRoom(roomId, room);
    });

    // 8. REJECT REQUEST (Host / Moderator only)
    socket.on("reject_request", async ({ requestId } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return;

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;

      if (participant.role !== "host" && participant.role !== "moderator") {
        return socket.emit("room_error", "Unauthorized: only hosts and moderators can reject requests.");
      }

      const requestIndex = room.requests.findIndex(
        (r) => r.id === requestId && r.status === "pending"
      );
      if (requestIndex === -1) {
        return socket.emit("room_error", "Request not found or already handled.");
      }

      const request = room.requests[requestIndex];
      room.requests.splice(requestIndex, 1);
      room.lastActivityAt = new Date();
      await room.save();

      io.to(roomId).emit("request_handled", {
        requestId: request.id,
        participantId: request.participantId,
        username: request.username,
        action: request.action,
        status: "rejected",
        handledBy: participant.username,
      });
      await broadcastRoom(roomId, room);
    });

    // 9. PROMOTE TO MODERATOR (Host only)
    socket.on("promote_moderator", async ({ targetParticipantId } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return;

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;

      if (participant.role !== "host") {
        return socket.emit("room_error", "Only the host can assign moderator roles.");
      }

      const target = room.participants.find((p) => p.id === targetParticipantId);
      if (!target) return socket.emit("room_error", "Participant not found.");
      if (target.role === "host") return socket.emit("room_error", "Cannot change host role.");

      target.role = "moderator";
      room.lastActivityAt = new Date();

      const systemMsg = {
        id: randomUUID(),
        senderId: "system",
        senderName: "System",
        senderRole: "system",
        text: `${target.username} was promoted to Moderator by ${participant.username}.`,
        timestamp: Date.now(),
      };
      room.messages.push(systemMsg);
      await room.save();

      io.to(roomId).emit("new_message", systemMsg);
      await broadcastRoom(roomId, room);
    });

    // 10. DEMOTE TO PARTICIPANT (Host only)
    socket.on("demote_moderator", async ({ targetParticipantId } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return;

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;

      if (participant.role !== "host") {
        return socket.emit("room_error", "Only the host can demote moderators.");
      }

      const target = room.participants.find((p) => p.id === targetParticipantId);
      if (!target) return socket.emit("room_error", "Participant not found.");
      if (target.role === "host") return socket.emit("room_error", "Cannot demote host.");

      target.role = "participant";
      room.lastActivityAt = new Date();

      const systemMsg = {
        id: randomUUID(),
        senderId: "system",
        senderName: "System",
        senderRole: "system",
        text: `${target.username} was demoted to Participant by ${participant.username}.`,
        timestamp: Date.now(),
      };
      room.messages.push(systemMsg);
      await room.save();

      io.to(roomId).emit("new_message", systemMsg);
      await broadcastRoom(roomId, room);
    });

    // 11. KICK PARTICIPANT (Host only)
    socket.on("kick_participant", async ({ targetParticipantId } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return;

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;

      if (participant.role !== "host") {
        return socket.emit("room_error", "Only the host can remove participants.");
      }
      if (targetParticipantId === participantId) {
        return socket.emit("room_error", "The host cannot remove themselves. Transfer host role or leave room instead.");
      }

      const target = room.participants.find((p) => p.id === targetParticipantId);
      if (!target) return socket.emit("room_error", "Participant not found.");

      room.kickedParticipantIds.push(targetParticipantId);

      if (target.socketId) {
        const targetSocket = io.sockets.sockets.get(target.socketId);
        if (targetSocket) {
          targetSocket.emit("kicked", "You were removed from this room by the host.");
          targetSocket.leave(roomId);
          targetSocket.data.roomId = null;
          targetSocket.data.participantId = null;
        }
      }

      const removedUsername = target.username;
      await removeParticipantFromRoom(room, targetParticipantId, "kicked");

      const systemMsg = {
        id: randomUUID(),
        senderId: "system",
        senderName: "System",
        senderRole: "system",
        text: `${removedUsername} was removed from the party by the host.`,
        timestamp: Date.now(),
      };
      // Reload room since removeParticipantFromRoom already saved it
      const updatedRoom = await Room.findOne({ roomId });
      if (updatedRoom) {
        updatedRoom.messages.push(systemMsg);
        await updatedRoom.save();
      }
      io.to(roomId).emit("new_message", systemMsg);
      await broadcastRoom(roomId, updatedRoom || room);
    });

    // 12. TRANSFER HOST (Host only)
    socket.on("transfer_host", async ({ targetParticipantId } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return;

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;

      if (participant.role !== "host") {
        return socket.emit("room_error", "Only the host can transfer host ownership.");
      }

      const target = room.participants.find((p) => p.id === targetParticipantId);
      if (!target) return socket.emit("room_error", "Participant not found.");

      participant.role = "moderator";
      target.role = "host";
      room.hostId = target.id;
      room.lastActivityAt = new Date();

      const systemMsg = {
        id: randomUUID(),
        senderId: "system",
        senderName: "System",
        senderRole: "system",
        text: `${participant.username} transferred host ownership to ${target.username}.`,
        timestamp: Date.now(),
      };
      room.messages.push(systemMsg);
      await room.save();

      io.to(roomId).emit("new_message", systemMsg);
      await broadcastRoom(roomId, room);
    });

    // 13. SEND CHAT MESSAGE
    socket.on("send_message", async ({ text } = {}) => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) {
        console.warn(`[send_message] Socket ${socket.id} not associated with active room`);
        return socket.emit("room_error", "Cannot send message: Not connected to an active room. Try rejoining.");
      }

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;

      const trimmed = String(text || "").trim();
      if (!trimmed) return;
      if (trimmed.length > 500) {
        return socket.emit("room_error", "Message cannot exceed 500 characters.");
      }

      const msg = {
        id: randomUUID(),
        senderId: participant.id,
        senderName: participant.username,
        senderRole: participant.role,
        text: trimmed,
        timestamp: Date.now(),
      };

      room.messages.push(msg);
      room.lastActivityAt = new Date();
      await room.save();

      console.log(`[Room ${roomId} Chat] message accepted for participant ${participant.id}`);
      io.to(roomId).emit("new_message", msg);
    });

    // 14. LEAVE ROOM
    socket.on("leave_room", async () => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return;

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;

      socket.leave(roomId);
      socket.data.roomId = null;
      socket.data.participantId = null;

      await removeParticipantFromRoom(room, participant.id, "left");
    });

    // 15. DISCONNECT
    socket.on("disconnect", async () => {
      const { roomId, participantId } = socket.data || {};
      if (!roomId) return;

      const room = await Room.findOne({ roomId });
      if (!room) return;
      const participant = room.participants.find((p) => p.id === participantId);
      if (!participant) return;
      if (participant.socketId !== socket.id) return;

      const disconnectedVersion = participant.connectionVersion || 0;
      const disconnectUpdate = await Room.updateOne(
        { roomId, participants: { $elemMatch: { id: participantId, socketId: socket.id } } },
        { $set: { "participants.$.connected": false, "participants.$.socketId": null } }
      );
      if (!disconnectUpdate.modifiedCount) return;

      // Grace period for reconnection (tab reload, network blip)
      setTimeout(() => {
        (async () => {
        const currentRoom = await Room.findOne({ roomId });
        if (!currentRoom) return;
        const p = currentRoom.participants.find((x) => x.id === participantId);
        if (
          p &&
          !p.connected &&
          !p.socketId &&
          (p.connectionVersion || 0) === disconnectedVersion
        ) {
          await removeParticipantFromRoom(currentRoom, participantId, "disconnected");
        }
        })().catch((err) => {
          console.error(`[Disconnect cleanup] ${err?.stack || err}`);
        });
      }, 20000);
    });
  });
}
