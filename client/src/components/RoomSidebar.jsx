function RoomSidebar({
  activeTab,
  setActiveTab,
  room,
  participant,
  isHost,
  canControl,
  pendingRequestsCount,
  chatBottomRef,
  chatInput,
  setChatInput,
  onSendMessage,
  onPromote,
  onDemote,
  onTransferHost,
  onKick,
  onApproveRequest,
  onRejectRequest,
  formatTime,
}) {
  return (
    <aside className="sidebar-panel">
      <div className="sidebar-tab-header">
        <button
          className={`sidebar-tab-btn ${activeTab === "chat" ? "active" : ""}`}
          onClick={() => setActiveTab("chat")}
        >
          💬 Chat
        </button>
        <button
          className={`sidebar-tab-btn ${activeTab === "participants" ? "active" : ""}`}
          onClick={() => setActiveTab("participants")}
        >
          👥 People
          <span className="tab-badge">{room?.participants?.length || 0}</span>
        </button>
        <button
          className={`sidebar-tab-btn ${activeTab === "requests" ? "active" : ""}`}
          onClick={() => setActiveTab("requests")}
        >
          ⚡ Requests
          {pendingRequestsCount > 0 && (
            <span className="tab-badge badge-alert">{pendingRequestsCount}</span>
          )}
        </button>
      </div>

      {activeTab === "chat" && (
        <div className="sidebar-tab-content">
          <div className="chat-messages">
            {room?.messages?.map((message) => {
              const isYou = message.senderId === participant.id;
              if (message.senderRole === "system") {
                return <div key={message.id} className="chat-system">{message.text}</div>;
              }
              return (
                <div key={message.id} className="chat-message">
                  <div className="chat-message-meta">
                    <span className={`chat-sender-name ${isYou ? "is-you" : ""}`}>
                      {message.senderName} {isYou ? "(You)" : ""}
                    </span>
                    {message.senderRole === "host" && <span className="role-badge host">Host</span>}
                    {message.senderRole === "moderator" && <span className="role-badge moderator">Mod</span>}
                    <span className="chat-time">
                      {new Date(message.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </div>
                  <div className={`chat-bubble ${isYou ? "bubble-you" : ""}`}>{message.text}</div>
                </div>
              );
            })}
            <div ref={chatBottomRef} />
          </div>
          <form className="chat-input-form" onSubmit={onSendMessage}>
            <input
              type="text"
              placeholder="Type a message..."
              maxLength={500}
              value={chatInput}
              onChange={(event) => setChatInput(event.target.value)}
            />
            <button type="submit" disabled={!chatInput.trim()}>Send</button>
          </form>
        </div>
      )}

      {activeTab === "participants" && (
        <div className="sidebar-tab-content">
          {room?.participants?.map((person) => {
            const isYou = person.id === participant.id;
            const isPersonHost = person.role === "host";
            const isModerator = person.role === "moderator";
            return (
              <div key={person.id} className="participant-item">
                <div className="participant-header">
                  <div className="participant-info">
                    {person.imageUrl ? (
                      <img src={person.imageUrl} alt={person.username} className="participant-avatar-img" />
                    ) : (
                      <div className="participant-avatar">{person.username.charAt(0).toUpperCase()}</div>
                    )}
                    <div>
                      <span className="participant-username">{person.username}</span>
                      {isYou && <span className="participant-you">(You)</span>}
                    </div>
                  </div>
                  <span className={`role-badge ${isPersonHost ? "host" : isModerator ? "moderator" : "participant"}`}>
                    {isPersonHost ? "👑 Host" : isModerator ? "🛡️ Mod" : "Viewer"}
                  </span>
                </div>
                {isHost && !isYou && (
                  <div className="participant-actions">
                    {!isModerator ? (
                      <button className="btn-sm-action" onClick={() => onPromote(person.id)} title="Promote to Moderator">+ Make Mod</button>
                    ) : (
                      <button className="btn-sm-action" onClick={() => onDemote(person.id)} title="Demote to Participant">- Demote</button>
                    )}
                    <button className="btn-sm-action" onClick={() => onTransferHost(person.id, person.username)} title="Transfer room ownership">Transfer Host</button>
                    <button className="btn-sm-action btn-sm-danger" onClick={() => onKick(person.id, person.username)} title="Remove user from room">Remove</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {activeTab === "requests" && (
        <div className="sidebar-tab-content">
          {room?.requests?.length ? room.requests.map((request) => (
            <div key={request.id} className="request-item">
              <div className="request-item-header">
                <span className="request-action-name">{request.action.replace("_", " ")}</span>
                <span className="request-timestamp">
                  {new Date(request.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                </span>
              </div>
              <div className="request-details">
                <strong>{request.username}</strong> requested to <strong>{request.action.replace("_", " ")}</strong>
                {request.currentTime !== null && ` at ${formatTime(request.currentTime)}`}
                {request.videoId && ` (Video: ${request.videoId})`}
              </div>
              {canControl && (
                <div className="request-actions-row">
                  <button className="btn-approve" onClick={() => onApproveRequest(request.id)}>✓ Approve</button>
                  <button className="btn-reject" onClick={() => onRejectRequest(request.id)}>✕ Reject</button>
                </div>
              )}
            </div>
          )) : (
            <div style={{ textAlign: "center", color: "#94a3b8", padding: "36px 16px", fontSize: "14px" }}>
              <p style={{ fontSize: "28px", margin: "0 0 10px" }}>⚡</p>
              <p style={{ fontWeight: 600, color: "#cbd5e1" }}>No pending requests</p>
              <p style={{ fontSize: "13px" }}>
                When participants request to play, pause, seek, or change videos, their requests will appear here for approval.
              </p>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}

export default RoomSidebar;
