import { randomBytes, randomUUID } from "crypto";

export function registerRoomRoutes(app, {
  io,
  Room,
  requireClerkAuth,
  createRoomRateLimit,
  joinRoomRateLimit,
  getClerkUserProfile,
  getSanitizedRoom,
  isLiveKitConfigured,
  createLiveKitAccess,
}) {
  // ─── REST: Health Check ───────────────────────────────────────────────────────

  app.get("/", async (req, res, next) => {
    try {
      const count = await Room.countDocuments();
      res.json({ status: "ok", service: "WatchParty Backend", roomsCount: count });
    } catch (err) { next(err); }
  });

  // ─── REST: CREATE ROOM ────────────────────────────────────────────────────────

  // Express 5 automatically forwards async errors — no try/catch needed.
  app.post("/api/rooms", requireClerkAuth, createRoomRateLimit, async (req, res) => {
    const userId = req.clerkUserId;
    const requestedUsername = typeof req.body.username === "string" ? req.body.username.trim() : "";
    if (requestedUsername.length > 40) {
      return res.status(400).json({ success: false, message: "Display names must be 40 characters or fewer." });
    }
    const profile = await getClerkUserProfile(userId, requestedUsername);
    const username = profile.username;

    if (!username) {
      return res.status(400).json({ success: false, message: "Username is required" });
    }

    let roomId;
    do {
      roomId = randomBytes(12).toString("hex");
    } while (await Room.exists({ roomId }));

    const host = {
      id: userId,
      clerkUserId: userId,
      username,
      imageUrl: profile.imageUrl,
      role: "host",
      socketId: null,
      connected: false,
      joinedAt: Date.now(),
    };

    const room = new Room({
      roomId,
      hostId: host.id,
      participants: [host],
      kickedParticipantIds: [],
      playback: {
        videoId: "",
        playbackState: "paused",
        currentTime: 0,
        lastUpdated: Date.now(),
      },
      requests: [],
      messages: [
        {
          id: randomUUID(),
          senderId: "system",
          senderName: "System",
          senderRole: "system",
          text: `Room created by ${username}. Welcome to WatchParty!`,
          timestamp: Date.now(),
        },
      ],
    });

    await room.save();
    console.log(`[Room Created] Room ID: ${roomId} by ${username}`);

    res.status(201).json({
      success: true,
      room: getSanitizedRoom(room),
      participant: host,
    });
  });

  // ─── REST: JOIN ROOM ──────────────────────────────────────────────────────────

  app.post("/api/rooms/:roomId/join", requireClerkAuth, joinRoomRateLimit, async (req, res) => {
    const userId = req.clerkUserId;
    const roomId = req.params.roomId?.toLowerCase().trim();
    if (!/^(?:[a-f0-9]{8}|[a-f0-9]{24})$/.test(roomId || "")) {
      return res.status(400).json({ success: false, message: "Invalid room code." });
    }
    const requestedUsername = typeof req.body.username === "string" ? req.body.username.trim() : "";
    if (requestedUsername.length > 40) {
      return res.status(400).json({ success: false, message: "Display names must be 40 characters or fewer." });
    }
    const profile = await getClerkUserProfile(userId, requestedUsername);
    const username = profile.username;

    if (!username) {
      return res.status(400).json({ success: false, message: "Username is required" });
    }

    const room = await Room.findOne({ roomId });
    if (!room) {
      return res.status(404).json({
        success: false,
        message: "Room not found. Please check the code and try again.",
      });
    }

    if (room.kickedParticipantIds.includes(userId)) {
      return res.status(403).json({
        success: false,
        message: "You have been removed from this room by the host.",
      });
    }

    let participant = room.participants.find(
      (p) => p.id === userId || p.clerkUserId === userId
    );
    if (participant) {
      participant.username = username;
      if (profile.imageUrl) participant.imageUrl = profile.imageUrl;
    }

    if (!participant) {
      if (room.participants.length >= 50) {
        return res.status(409).json({ success: false, message: "This room has reached its participant limit." });
      }
      participant = {
        id: userId,
        clerkUserId: userId,
        username,
        imageUrl: profile.imageUrl,
        role: room.participants.length === 0 ? "host" : "participant",
        socketId: null,
        connected: false,
        joinedAt: Date.now(),
      };
      room.participants.push(participant);
      console.log(`[Join Room] ${username} joined room ${roomId}`);

      const systemMsg = {
        id: randomUUID(),
        senderId: "system",
        senderName: "System",
        senderRole: "system",
        text: `${username} joined the party.`,
        timestamp: Date.now(),
      };
      room.messages.push(systemMsg);
      io.to(roomId).emit("new_message", systemMsg);
    }

    room.lastActivityAt = new Date();
    await room.save();

    res.status(200).json({ success: true, room: getSanitizedRoom(room), participant });
  });

  // ─── REST: GET ROOM INFO ──────────────────────────────────────────────────────

  app.get("/api/rooms/:roomId", requireClerkAuth, async (req, res) => {
    const roomId = req.params.roomId?.toLowerCase().trim();
    const room = await Room.findOne({ roomId });
    if (!room) {
      return res.status(404).json({ success: false, message: "Room not found" });
    }
    const participant = room.participants.find(
      (member) => member.id === req.clerkUserId || member.clerkUserId === req.clerkUserId
    );
    if (!participant || room.kickedParticipantIds.includes(req.clerkUserId)) {
      return res.status(403).json({ success: false, message: "Join this room to view its details." });
    }
    res.json({ success: true, room: getSanitizedRoom(room) });
  });

  app.post("/api/rooms/:roomId/livekit-token", requireClerkAuth, async (req, res) => {
    const roomId = req.params.roomId?.trim().toLowerCase();
    if (!/^(?:[a-f0-9]{8}|[a-f0-9]{24})$/.test(roomId || "")) {
      return res.status(400).json({ success: false, message: "Invalid room code." });
    }

    const userId = req.clerkUserId;
    const room = await Room.findOne({ roomId });
    if (!room) {
      return res.status(404).json({ success: false, message: "Room not found." });
    }

    if (room.kickedParticipantIds.includes(userId)) {
      return res.status(403).json({ success: false, message: "You have been removed from this room." });
    }

    const participant = room.participants.find(
      (member) => member.id === userId || member.clerkUserId === userId
    );
    if (!participant) {
      return res.status(403).json({ success: false, message: "Join this watch party before entering its call." });
    }

    if (!isLiveKitConfigured()) {
      return res.status(503).json({
        success: false,
        message: "Voice and video calling is not configured yet.",
      });
    }

    const callAccess = await createLiveKitAccess({
      roomName: room.roomId,
      participantName: participant.username,
    });
    res.json({ success: true, ...callAccess });
  });
}
