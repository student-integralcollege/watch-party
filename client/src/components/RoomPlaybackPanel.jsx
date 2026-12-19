import YouTubePlayer from "./YouTubePlayer";

function RoomPlaybackPanel({
  room,
  command,
  canControl,
  isHost,
  isModerator,
  isPlaying,
  currentTime,
  duration,
  videoUrl,
  setVideoUrl,
  setCurrentTime,
  setDuration,
  setRequestSeekTime,
  setRequestModalAction,
  onLoadVideo,
  onPlay,
  onPause,
  onSeekChange,
  onSeekCommit,
  formatTime,
}) {
  return (
    <section className="video-card">
      {/* YouTube Player */}
      <YouTubePlayer
        key={room?.videoId || "no-video"}
        videoId={room?.videoId}
        command={command}
        canControl={canControl}
        onTimeUpdate={setCurrentTime}
        onDurationChange={setDuration}
      />

      {/* Video URL Input */}
      <div className="video-input-group">
        <input
          type="text"
          placeholder={
            canControl
              ? "Paste YouTube video link (watch?v=, youtu.be/, shorts, embed)..."
              : "Suggest a YouTube video link to request approval..."
          }
          value={videoUrl}
          onChange={(e) => setVideoUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && onLoadVideo()}
        />
        <button
          className="btn-primary"
          onClick={onLoadVideo}
          disabled={!videoUrl.trim()}
        >
          {canControl ? "Load Video" : "Request Video"}
        </button>
      </div>

      {/* Authoritative Playback Controls */}
      <div className="controls-panel">
        <div className="controls-toolbar">
          <div className="playback-buttons">
            {canControl ? (
              <>
                <button
                  className={`btn-ctrl ${isPlaying ? "active" : ""}`}
                  onClick={onPlay}
                  disabled={!room?.videoId}
                  title="Play video for everyone"
                >
                  ▶ Play
                </button>
                <button
                  className={`btn-ctrl ${!isPlaying ? "active" : ""}`}
                  onClick={onPause}
                  disabled={!room?.videoId}
                  title="Pause video for everyone"
                >
                  ⏸ Pause
                </button>
              </>
            ) : (
              <>
                <button
                  className="btn-ctrl"
                  onClick={onPlay}
                  disabled={!room?.videoId}
                  title="Request host to play"
                >
                  Request Play
                </button>
                <button
                  className="btn-ctrl"
                  onClick={onPause}
                  disabled={!room?.videoId}
                  title="Request host to pause"
                >
                  Request Pause
                </button>
                <button
                  className="btn-ctrl"
                  onClick={() => {
                    setRequestSeekTime(Math.floor(currentTime));
                    setRequestModalAction("seek");
                  }}
                  disabled={!room?.videoId}
                >
                  Request Seek
                </button>
              </>
            )}
          </div>

          <div className="time-counter">
            {formatTime(currentTime)} / {formatTime(duration)}
          </div>
        </div>

        {/* Seek Bar */}
        <div className="seek-container">
          <input
            type="range"
            className="seek-slider"
            min="0"
            max={duration > 0 ? duration : 100}
            step="1"
            value={currentTime}
            disabled={!canControl || !room?.videoId}
            onChange={(e) => onSeekChange(e.target.value)}
            onPointerDown={() => onSeekChange(null)}
            onPointerUp={onSeekCommit}
            onTouchEnd={onSeekCommit}
            onKeyDown={() => onSeekChange(null)}
            onKeyUp={onSeekCommit}
            title={
              canControl
                ? "Seek playback"
                : "Participants must use 'Request Seek' to jump time"
            }
          />
        </div>

        {/* Role Notice Banner */}
        <div
          className={`role-notice-banner ${
            isHost
              ? "notice-host"
              : isModerator
              ? "notice-moderator"
              : "notice-participant"
          }`}
        >
          {isHost && (
            <span>
              👑 <strong>Host:</strong> You have full playback control, member moderation, and request approval.
            </span>
          )}
          {isModerator && (
            <span>
              🛡️ <strong>Moderator:</strong> You can control playback and approve participant requests.
            </span>
          )}
          {!canControl && (
            <span>
              👀 <strong>Participant:</strong> Playback is synchronized automatically. Click request buttons above to ask for controls.
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

export default RoomPlaybackPanel;
