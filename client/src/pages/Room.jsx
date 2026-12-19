import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import { UserButton, useAuth } from "@clerk/clerk-react";
import RoomSidebar from "../components/RoomSidebar";
import RoomPlaybackPanel from "../components/RoomPlaybackPanel";
import { SOCKET_URL, SOCKET_TRANSPORTS } from "../utils/config";
import { extractVideoId } from "../utils/youtube";

const LiveCallPanel = lazy(() => import("../components/LiveCallPanel"));

function Room({ roomId, participant, initialRoom, onLeave }) {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const socketRef = useRef(null);
  const chatBottomRef = useRef(null);
  const pendingSeekRef = useRef(null);

  const [room, setRoom] = useState(initialRoom);
  const [connected, setConnected] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState("connecting");
  const [command, setCommand] = useState(null);
  const [videoUrl, setVideoUrl] = useState("");
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [activeTab, setActiveTab] = useState("chat"); 
  const [callOpen, setCallOpen] = useState(false);
  const [chatInput, setChatInput] = useState("");
  const [toasts, setToasts] = useState([]);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [requestModalAction, setRequestModalAction] = useState(null);
  const [requestSeekTime, setRequestSeekTime] = useState(0);

  // Toast notification helper
  function addToast(text, type = "info") {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }

  // Derive current participant's up-to-date role from room state
  const currentParticipant =
    room?.participants?.find((p) => p.id === participant.id) || participant;
  const isHost =
    room?.hostId === participant.id || currentParticipant.role === "host";
  const isModerator = currentParticipant.role === "moderator";
  const canControl = isHost || isModerator;

  // Socket Connection and Event Listeners
  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;

    const socket = io(SOCKET_URL, {
      auth: async (cb) => {
        try {
          const token = await getToken();
          cb({ token });
        } catch {
          cb({ token: null });
        }
      },
      reconnectionAttempts: 8,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000,
      transports: SOCKET_TRANSPORTS,
      tryAllTransports: true,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      setConnected(true);
      setConnectionStatus("rejoining");
      socket.emit("join_room", {
        roomId,
        username: participant.username,
      });
    });

    socket.on("disconnect", () => {
      setConnected(false);
      setConnectionStatus("reconnecting");
    });

    socket.io.on("reconnect_failed", () => setConnectionStatus("offline"));

    socket.on("connect_error", (err) => {
      console.warn("Socket connection error:", err.message);
      if (err.message?.toLowerCase().includes("unauthorized")) {
        addToast("Session expired or unauthorized. Please sign in again.", "error");
      }
    });

    socket.on("room_joined", (syncedRoom) => {
      setRoom(syncedRoom);
      setConnectionStatus("connected");
    });

    socket.on("room_updated", (updatedRoom) => {
      setRoom(updatedRoom);
    });

    socket.on("playback_sync", (syncData) => {
      setCommand(syncData);
      setCurrentTime(syncData.currentTime || 0);

      setRoom((prev) =>
        prev
          ? {
              ...prev,
              videoId: syncData.videoId,
              playbackState: syncData.playbackState,
              currentTime: syncData.currentTime,
            }
          : prev
      );
    });

    socket.on("new_message", (msg) => {
      setRoom((prev) => {
        if (!prev) return prev;
        const exists = prev.messages?.some((m) => m.id === msg.id);
        if (exists) return prev;
        return {
          ...prev,
          messages: [...(prev.messages || []), msg],
        };
      });
    });

    socket.on("new_approval_request", (req) => {
      addToast(
        `New request: ${req.username} requested to ${req.action.replace("_", " ")}`,
        "info"
      );
    });

    socket.on("request_handled", (data) => {
      if (data.participantId === participant.id) {
        if (data.status === "approved") {
          addToast(
            `Your '${data.action.replace("_", " ")}' request was approved by ${data.handledBy}!`,
            "success"
          );
        } else {
          addToast(
            `Your '${data.action.replace("_", " ")}' request was rejected by ${data.handledBy}.`,
            "error"
          );
        }
      }
    });

    socket.on("request_submitted", (data) => {
      addToast(`Request for '${data.action.replace("_", " ")}' submitted to room host.`, "info");
    });

    socket.on("kicked", (reason) => {
      alert(reason || "You were removed from this room by the host.");
      onLeave();
    });

    socket.on("room_error", (message) => {
      addToast(message, "error");
    });

    return () => {
      // NOTE: Do NOT emit "leave_room" here!
      // In React StrictMode or hot-reloading, unmounts are temporary.
      // Explicit leave only happens when clicking "Leave Room".
      socket.disconnect();
    };
  }, [roomId, participant.id, participant.username, isLoaded, isSignedIn, getToken, onLeave]);

  // Auto-scroll chat to bottom
  useEffect(() => {
    if (activeTab === "chat") {
      chatBottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [room?.messages, activeTab]);

  // Copy shareable invite link
  function handleCopyInviteLink() {
    const inviteUrl = `${window.location.origin}/room/${roomId}`;
    navigator.clipboard.writeText(inviteUrl).then(() => {
      setCopiedLink(true);
      addToast("Invite link copied to clipboard!", "success");
      setTimeout(() => setCopiedLink(false), 2500);
    });
  }

  // Copy room code
  function handleCopyRoomCode() {
    navigator.clipboard.writeText(roomId).then(() => {
      setCopiedCode(true);
      addToast("Room code copied to clipboard!", "success");
      setTimeout(() => setCopiedCode(false), 2500);
    });
  }

  // Explicit user leave
  function handleLeaveRoom() {
    socketRef.current?.emit("leave_room");
    onLeave();
  }

  // Handle Video Change
  function handleLoadVideo() {
    const trimmed = videoUrl.trim();
    if (!trimmed) {
      addToast("Please enter a YouTube video URL or ID.", "error");
      return;
    }

    const res = extractVideoId(trimmed);
    if (!res.valid) {
      addToast(res.error, "error");
      return;
    }

    if (!socketRef.current || !connected) {
      addToast("Connecting to room server... Please try in a moment.", "error");
      return;
    }

    if (canControl) {
      socketRef.current.emit("change_video", { videoId: res.videoId });
      setVideoUrl("");
    } else {
      // Participant requesting video change
      socketRef.current.emit("request_action", {
        action: "change_video",
        videoId: res.videoId,
      });
      setVideoUrl("");
      addToast("Video change request sent to host for approval.", "info");
    }
  }

  // Handle Play
  function handlePlayClick() {
    if (!socketRef.current || !connected) {
      addToast("Not connected to room server.", "error");
      return;
    }

    if (canControl) {
      socketRef.current.emit("play", { currentTime });
    } else {
      socketRef.current.emit("request_action", {
        action: "play",
        currentTime,
      });
    }
  }

  // Handle Pause
  function handlePauseClick() {
    if (!socketRef.current || !connected) {
      addToast("Not connected to room server.", "error");
      return;
    }

    if (canControl) {
      socketRef.current.emit("pause", { currentTime });
    } else {
      socketRef.current.emit("request_action", {
        action: "pause",
        currentTime,
      });
    }
  }

  // Handle Seek slider change
  function handleSeekChange(newTime) {
    if (newTime === null) {
      pendingSeekRef.current = null;
      return;
    }
    const time = Number(newTime);
    setCurrentTime(time);
    pendingSeekRef.current = time;
  }

  function handleSeekCommit() {
    const time = pendingSeekRef.current;
    pendingSeekRef.current = null;
    if (time === null || time === undefined || !canControl) return;
    if (!socketRef.current?.connected) {
      addToast("Reconnecting. Your seek was not sent.", "error");
      return;
    }
    socketRef.current.emit("seek", { currentTime: time });
  }

  // Submit seek request for Participant
  function handleParticipantSeekRequest() {
    socketRef.current?.emit("request_action", {
      action: "seek",
      currentTime: Number(requestSeekTime),
    });
    setRequestModalAction(null);
  }

  // Approval Request Actions
  function handleApproveRequest(requestId) {
    socketRef.current?.emit("approve_request", { requestId });
  }

  function handleRejectRequest(requestId) {
    socketRef.current?.emit("reject_request", { requestId });
  }

  // Role Management Actions
  function handlePromote(targetId) {
    socketRef.current?.emit("promote_moderator", { targetParticipantId: targetId });
  }

  function handleDemote(targetId) {
    socketRef.current?.emit("demote_moderator", { targetParticipantId: targetId });
  }

  function handleKick(targetId, targetName) {
    if (window.confirm(`Are you sure you want to remove ${targetName} from the party?`)) {
      socketRef.current?.emit("kick_participant", { targetParticipantId: targetId });
    }
  }

  function handleTransferHost(targetId, targetName) {
    if (window.confirm(`Transfer host ownership to ${targetName}? You will become a moderator.`)) {
      socketRef.current?.emit("transfer_host", { targetParticipantId: targetId });
    }
  }

  // Chat Submission
  function handleSendMessage(e) {
    e.preventDefault();
    const text = chatInput.trim();
    if (!text) return;

    if (!socketRef.current || !connected) {
      addToast("Not connected to room server.", "error");
      return;
    }

    socketRef.current.emit("send_message", { text });
    setChatInput("");
  }

  // Format seconds to mm:ss or hh:mm:ss
  function formatTime(seconds) {
    const total = Math.floor(seconds || 0);
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;

    if (hrs > 0) {
      return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    return `${mins}:${String(secs).padStart(2, "0")}`;
  }

  const isPlaying = room?.playbackState === "playing";
  const pendingRequestsCount = room?.requests?.length || 0;

  return (
    <div className="room-container">
      {/* HEADER */}
      <header className="room-header">
        <div className="room-brand">
          <h1>WatchParty</h1>

          <div
            className="room-code-tag"
            onClick={handleCopyRoomCode}
            style={{ cursor: "pointer" }}
            title="Click to copy room code"
          >
            <span>Room:</span>
            <strong>{roomId}</strong>
            <span style={{ fontSize: "11px", color: "#94a3b8" }}>
              {copiedCode ? "✓ Copied" : "📋"}
            </span>
          </div>

          <div className="status-pill">
            <span
              className={`status-dot ${connectionStatus === "connected" ? "status-connected" : connectionStatus === "offline" ? "status-offline" : "status-connecting"}`}
            />
            <span>
              {connectionStatus === "connected"
                ? "Connected"
                : connectionStatus === "rejoining"
                  ? "Rejoining..."
                  : connectionStatus === "offline"
                    ? "Offline"
                    : connectionStatus === "reconnecting"
                      ? "Reconnecting..."
                      : "Connecting..."}
            </span>
            {connectionStatus === "offline" && (
              <button
                type="button"
                className="connection-retry"
                onClick={() => {
                  setConnectionStatus("connecting");
                  socketRef.current?.connect();
                }}
              >
                Retry
              </button>
            )}
          </div>
        </div>

        <div className="room-header-actions">
          <button className="btn-secondary" onClick={handleCopyInviteLink}>
            {copiedLink ? "✓ Link Copied!" : "🔗 Copy Invite Link"}
          </button>

          <button className="btn-danger" onClick={handleLeaveRoom}>
            Leave Room
          </button>

          <UserButton />
        </div>
      </header>

      {/* MAIN LAYOUT */}
      <div className="room-grid">
        <div className="room-main-column">
          <RoomPlaybackPanel
            room={room}
            command={command}
            canControl={canControl}
            isHost={isHost}
            isModerator={isModerator}
            isPlaying={isPlaying}
            currentTime={currentTime}
            duration={duration}
            videoUrl={videoUrl}
            setVideoUrl={setVideoUrl}
            setCurrentTime={setCurrentTime}
            setDuration={setDuration}
            setRequestSeekTime={setRequestSeekTime}
            setRequestModalAction={setRequestModalAction}
            onLoadVideo={handleLoadVideo}
            onPlay={handlePlayClick}
            onPause={handlePauseClick}
            onSeekChange={handleSeekChange}
            onSeekCommit={handleSeekCommit}
            formatTime={formatTime}
          />
          {callOpen ? (
            <>
              <div className="call-panel-actions">
                <button className="btn-secondary" onClick={() => setCallOpen(false)}>Leave call</button>
              </div>
              <Suspense fallback={<div className="live-call-card call-empty-state">Loading call controls…</div>}>
                <LiveCallPanel key={roomId} roomId={roomId} getToken={getToken} />
              </Suspense>
            </>
          ) : (
            <section className="live-call-card call-launch-card" aria-label="Room audio and video">
              <div>
                <h2>Room audio &amp; video</h2>
                <p>Join the optional call when you are ready. Your camera and microphone start off.</p>
              </div>
              <button className="btn-primary" onClick={() => setCallOpen(true)}>Join call</button>
            </section>
          )}
        </div>

        <RoomSidebar
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          room={room}
          participant={participant}
          isHost={isHost}
          canControl={canControl}
          pendingRequestsCount={pendingRequestsCount}
          chatBottomRef={chatBottomRef}
          chatInput={chatInput}
          setChatInput={setChatInput}
          onSendMessage={handleSendMessage}
          onPromote={handlePromote}
          onDemote={handleDemote}
          onTransferHost={handleTransferHost}
          onKick={handleKick}
          onApproveRequest={handleApproveRequest}
          onRejectRequest={handleRejectRequest}
          formatTime={formatTime}
        />
      </div>

      {/* PARTICIPANT SEEK MODAL */}
      {requestModalAction === "seek" && (
        <div className="request-modal-overlay">
          <div className="request-modal-box">
            <h3>Request Seek Position</h3>
            <p style={{ fontSize: "14px", color: "#94a3b8" }}>
              Choose a playback timestamp to request permission from the host:
            </p>

            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <input
                type="range"
                className="seek-slider"
                min="0"
                max={duration > 0 ? duration : 100}
                value={requestSeekTime}
                onChange={(e) => setRequestSeekTime(Number(e.target.value))}
              />
              <span className="time-counter">
                {formatTime(requestSeekTime)}
              </span>
            </div>

            <div style={{ display: "flex", gap: "10px", marginTop: "10px" }}>
              <button
                className="btn-secondary"
                style={{ flex: 1 }}
                onClick={() => setRequestModalAction(null)}
              >
                Cancel
              </button>
              <button
                className="btn-primary"
                style={{ flex: 1 }}
                onClick={handleParticipantSeekRequest}
              >
                Send Request
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TOAST NOTIFICATIONS */}
      <div className="toast-container">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast toast-${toast.type}`}>
            <span>{toast.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default Room;
