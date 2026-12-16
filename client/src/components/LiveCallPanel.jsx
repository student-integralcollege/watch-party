import { useEffect, useState } from "react";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  TrackToggle,
  useConnectionState,
  useLocalParticipant,
  useParticipants,
  useTracks,
  VideoTrack,
} from "@livekit/components-react";
import { ConnectionState, Track } from "livekit-client";
import { BACKEND_URL } from "../utils/config";

const liveKitRoomOptions = { adaptiveStream: true, dynacast: true };

function getMediaErrorMessage(error) {
  if (error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError") {
    return "Allow camera or microphone access in your browser settings, then try again.";
  }
  if (error?.name === "NotFoundError" || error?.name === "DevicesNotFoundError") {
    return "No camera or microphone was found on this device.";
  }
  return error?.message || "Could not access the selected media device.";
}

function ParticipantTile({ participant, cameraTracks }) {
  const displayName = participant.name || "Watch party guest";
  const cameraTrack = cameraTracks.find(
    (trackRef) =>
      trackRef.participant.sid === participant.sid && trackRef.publication?.track
  );
  const hasVideo = participant.isCameraEnabled && cameraTrack;

  return (
    <article
      className={`call-participant-tile ${participant.isSpeaking ? "is-speaking" : ""}`}
      aria-label={`${displayName}${participant.isSpeaking ? ", speaking" : ""}`}
    >
      <div className="call-video-frame">
        {hasVideo ? (
          <VideoTrack trackRef={cameraTrack} />
        ) : (
          <div className="call-camera-placeholder">
            <span>{displayName.charAt(0).toUpperCase()}</span>
            <small>Camera off</small>
          </div>
        )}
        {participant.isSpeaking && <span className="call-speaking-badge">Speaking</span>}
      </div>
      <div className="call-participant-meta">
        <strong>{displayName}</strong>
        <div className="call-media-status">
          <span>{participant.isCameraEnabled ? "Camera on" : "Camera off"}</span>
          <span>{participant.isMicrophoneEnabled ? "Mic on" : "Muted"}</span>
        </div>
      </div>
    </article>
  );
}

function LiveCallControls({ onLeaveCall, onReconnect, connectionError }) {
  const participants = useParticipants();
  const { isCameraEnabled, isMicrophoneEnabled } = useLocalParticipant();
  const cameraTracks = useTracks([
    { source: Track.Source.Camera, withPlaceholder: true },
  ]);
  const connectionState = useConnectionState();
  const [mediaError, setMediaError] = useState("");

  const connectionLabel = {
    [ConnectionState.Connected]: "Connected",
    [ConnectionState.Connecting]: "Connecting",
    [ConnectionState.Reconnecting]: "Reconnecting",
    [ConnectionState.SignalReconnecting]: "Reconnecting",
    [ConnectionState.Disconnected]: "Disconnected",
  }[connectionState] || "Connecting";

  function handleDeviceError(error) {
    setMediaError(getMediaErrorMessage(error));
  }

  return (
    <>
      <RoomAudioRenderer />
      <div className="live-call-toolbar">
        <span className="call-participant-count">
          {participants.length} {participants.length === 1 ? "person" : "people"}
        </span>
        <span className={`call-connection-state ${connectionState === ConnectionState.Connected ? "is-connected" : ""}`}>
          {connectionLabel}
        </span>
      </div>

      {(connectionError || mediaError) && (
        <p className="call-error-message" role="status">
          {mediaError || connectionError}
        </p>
      )}

      {participants.length > 0 ? (
        <div className="call-participant-grid">
          {participants.map((participant) => (
            <ParticipantTile
              key={participant.sid}
              participant={participant}
              cameraTracks={cameraTracks}
            />
          ))}
        </div>
      ) : (
        <div className="call-empty-state">Waiting for others to join the call.</div>
      )}

      <div className="call-controls">
        <TrackToggle
          source={Track.Source.Microphone}
          initialState={false}
          showIcon={false}
          className="call-control-button"
          onDeviceError={handleDeviceError}
          onChange={() => setMediaError("")}
        >
          {isMicrophoneEnabled ? "Mute microphone" : "Unmute microphone"}
        </TrackToggle>
        <TrackToggle
          source={Track.Source.Camera}
          initialState={false}
          showIcon={false}
          className="call-control-button"
          onDeviceError={handleDeviceError}
          onChange={() => setMediaError("")}
        >
          {isCameraEnabled ? "Turn camera off" : "Turn camera on"}
        </TrackToggle>
        {connectionState === ConnectionState.Disconnected && (
          <button className="call-control-button" onClick={onReconnect}>
            Reconnect
          </button>
        )}
        <button className="call-control-button call-leave-button" onClick={onLeaveCall}>
          Leave call
        </button>
      </div>
    </>
  );
}

function LiveCallPanel({ roomId, getToken }) {
  const [shouldJoin, setShouldJoin] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [credentials, setCredentials] = useState(null);
  const [tokenError, setTokenError] = useState("");
  const [connectionError, setConnectionError] = useState("");

  useEffect(() => {
    if (!shouldJoin) return undefined;

    const controller = new AbortController();
    let isCurrentRequest = true;

    async function requestCallToken() {
      try {
        const authToken = await getToken();
        if (!authToken) throw new Error("Your session expired. Sign in again to join the call.");

        const response = await fetch(
          `${BACKEND_URL}/api/rooms/${encodeURIComponent(roomId)}/livekit-token`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${authToken}` },
            signal: controller.signal,
          }
        );
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          const message = result.message || (response.status === 404
            ? "The backend does not have the LiveKit token route yet. Redeploy the server project, then try again."
            : "Could not join the voice and video call.");
          throw new Error(message);
        }
        if (!result.token || !result.serverUrl) {
          throw new Error("The call service returned an incomplete connection response.");
        }

        if (isCurrentRequest) setCredentials(result);
      } catch (error) {
        if (error.name !== "AbortError" && isCurrentRequest) {
          setTokenError(error.message || "The voice and video call is unavailable.");
        }
      }
    }

    requestCallToken();
    return () => {
      isCurrentRequest = false;
      controller.abort();
    };
  }, [roomId, getToken, shouldJoin, attempt]);

  function leaveCall() {
    setShouldJoin(false);
    setCredentials(null);
    setTokenError("");
    setConnectionError("");
  }

  function reconnectCall() {
    setTokenError("");
    setConnectionError("");
    setCredentials(null);
    setAttempt((current) => current + 1);
    setShouldJoin(true);
  }

  return (
    <section className="live-call-card" aria-label="Voice and video call">
      <div className="live-call-heading">
        <div>
          <h2>Party call</h2>
          <p>Talk while you watch. Your camera and microphone start off.</p>
        </div>
        {!shouldJoin && <span className="call-connection-state">Call left</span>}
      </div>

      {!shouldJoin ? (
        <button className="call-control-button" onClick={reconnectCall}>Rejoin call</button>
      ) : tokenError ? (
        <div className="call-error-panel" role="alert">
          <p>{tokenError}</p>
          <button className="call-control-button" onClick={reconnectCall}>Try again</button>
        </div>
      ) : credentials ? (
        <LiveKitRoom
          key={`${roomId}-${attempt}`}
          serverUrl={credentials.serverUrl}
          token={credentials.token}
          connect={shouldJoin}
          audio={false}
          video={false}
          options={liveKitRoomOptions}
          onError={(error) => setConnectionError(error.message || "The call connection failed.")}
          onMediaDeviceFailure={(failure) => setConnectionError(getMediaErrorMessage(failure))}
        >
          <LiveCallControls
            onLeaveCall={leaveCall}
            onReconnect={reconnectCall}
            connectionError={connectionError}
          />
        </LiveKitRoom>
      ) : (
        <div className="call-empty-state">Connecting to the call service…</div>
      )}
    </section>
  );
}

export default LiveCallPanel;
