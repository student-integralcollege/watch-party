# WatchParty bottlenecks, network handling, and security

Assessment date: 2026-12-20

This is a code-based review of the current repository. Performance impact should be confirmed with production metrics and load tests. The findings below are ordered by user impact and risk.

## Implementation progress

The first application fixes are in place. Playback seek now sends one command when the slider is released, and playback broadcasts no longer reload or resend the full room snapshot. Room detail reads require membership. New rooms use 96-bit random invite codes, while existing 8-character codes remain valid. Socket joins and room entry are rate limited, payloads and room sizes are bounded, chat logging omits message text, and disconnect cleanup checks the current socket and connection version. Reconnection shows a rejoining state, supports polling fallback, and offers a retry button after the retry limit. Calls are opt in, so the LiveKit code and token request load only when someone joins the call.

The code now supports cross-instance Socket.IO delivery and shared HTTP and socket-action limits when `REDIS_URL` is configured. This workspace does not contain production Redis credentials, so the shared mode still needs to be enabled in the deployment environment. The Socket.IO Redis adapter distributes broadcasts, but polling fallback still needs sticky sessions. Concurrent room-document saves now use Mongoose optimistic concurrency and return a retryable conflict instead of silently overwriting concurrent changes. Basic security headers and structured request timing/status logs are also enabled.

## Prioritized work list

| Priority | Finding | User impact | Recommended resolution |
| --- | --- | --- | --- |
| P0 | Playback actions write MongoDB and then fetch the room again to broadcast a full snapshot. Seeking emits on every slider change. | A host dragging the seek bar can cause a burst of database reads and writes, increasing latency for everyone and potentially making playback feel behind. | Make seek updates local while dragging. Commit one seek when the user releases the slider. Broadcast the already-loaded sanitized snapshot after a successful write, or publish a compact playback event and reserve room snapshots for membership changes. Add per-room command coalescing and measure event-to-render latency. |
| P0 | Cross-instance socket delivery needs Redis configured in deployment. | Without Redis, users connected to separate server processes can miss room broadcasts. | Optional Redis adapter and shared Redis action limits are implemented. Set `REDIS_URL` on each instance and use private Redis networking. Polling still requires sticky sessions. |
| P1 | Network recovery depends on WebSocket-only transport and stops after 15 reconnect attempts. Disconnection cleanup removes a participant after 20 seconds without checking whether a newer socket has replaced the old one. | Users behind networks that block WebSockets can fail to join. A brief outage can end a session. Reopening a second tab or reconnecting quickly can still result in removal when the old socket's timer fires. | Show explicit connecting, reconnecting, offline, and rejoining states. Retry with bounded exponential backoff and a manual retry control. On reconnect, fetch authoritative room/playback state. Tie disconnect cleanup to the socket ID or a reconnect generation so a stale timer cannot remove an active participant. Use polling fallback when the hosting setup supports session affinity, or move sockets to a host that supports it. |
| P1 | Room reads return participants, chat history, and request state to any signed-in user who knows a room code. The read route does not verify room membership. | An authenticated person with a code can inspect room details without joining. | Require the caller to be an active room participant for room snapshots. Return only fields needed by each client. Keep invite-based joining as the explicit access path. |
| P1 | Older eight-character hexadecimal room codes have 32 bits of entropy. | Automated guessing can target existing legacy rooms. New room IDs are harder to guess, though event floods can still consume server capacity or spam a room. | New rooms now use 96-bit random codes. Older codes remain valid for compatibility. Per-account create/join limits, socket event limits, payload bounds, and participant/request caps are in place. Add a shared limiter store when running multiple server instances. |
| P1 | Room state remains in one MongoDB document. | As rooms and chat grow, writes contend and each action has increasing database cost. | Mongoose optimistic concurrency now detects overlapping document saves and returns a retryable conflict. Playback commands avoid full snapshots. A separate persistence model for chat and presence may still be needed at higher scale. |
| P1 | A socket join fallback references `getClerkUserProfile`, but that function is not passed into `registerRoomSocketHandlers`. | If a socket joins without a participant record already created through the REST join route, that path throws and the join fails with a generic error. | Pass the profile lookup dependency into the socket handler, or make socket joining require the REST-created participant record and return a clear actionable error. Add a test for direct socket join and reconnect. |
| P2 | Production build emits a 631 kB minified LiveKit chunk. | Users download a large optional calling bundle even when room calls are unused, particularly costly on mobile or slow connections. | Inspect bundle composition and lazy-load the call implementation only when the user opens/joins calls. Split LiveKit UI and vendor chunks where practical. Set performance budgets and verify the first-load transfer size. |
| P2 | Chat and room snapshots are persisted in the same room document. Messages are capped at 100, but each save still carries room state and sanitization returns up to 60 messages. | Chat and participant updates make unrelated room operations heavier, and room updates transmit repeated chat history. | Store chat separately or emit message deltas. Keep room snapshots focused on membership and playback. Add pagination for chat if history grows beyond the current small cap. |
| P2 | Chat text is logged to server output. | Conversation content can be retained in deployment logs and seen by operators or log processors. | Remove message bodies from logs. Log event IDs, room ID, actor ID, and outcome only, with retention and access controls. |
| P2 | API and Socket.IO CORS accept requests without an Origin header. | Non-browser clients can call the service without the browser-origin check. CORS is not authentication, but this makes the allowlist less meaningful as a browser boundary. | Token authentication remains the actual control. Keep this behavior documented for non-browser clients, and add CSRF protections if cookie-based auth is introduced. |

## Recommended user experience on unstable networks

1. Keep the room shell usable while disconnected and label the current state clearly. Distinguish a temporary reconnect from a signed-out session or an unavailable server.
2. Reconnect automatically with exponential backoff and jitter. Offer a visible retry button after repeated failure. Do not silently stop after a short fixed series of attempts.
3. After reconnection, reauthenticate, rejoin the room, then request one authoritative room and playback snapshot. Avoid replaying stale queued play, pause, or seek commands that may now conflict with the host's current state.
4. For chat, either keep unsent text in the input with a retry action or show a delivery state. Do not show a message as sent until the server acknowledges it. Use message IDs to prevent duplicate delivery on retry.
5. Coalesce rapid slider movement into a single seek on release. During buffering, show a clear buffering indicator and avoid repeatedly seeking the YouTube player. Offer a lower-bandwidth call option that disables video while keeping audio.
6. If call media fails, preserve the watch party and chat. Make audio/video reconnect independent from the Socket.IO watch-room reconnect and clearly explain camera/microphone permission errors.
7. Test simulated packet loss, high latency, network switching, blocked WebSockets, token expiry, background-tab throttling, and reconnecting multiple tabs.

## Security work order

1. Enforce room membership on room-detail reads, and keep authorization checks server-side for every socket event.
2. Add rate limits and bounded resource use for room creation, joining, chat, requests, and playback events. Cap message frequency, request count, participant count, and request lifetime.
3. Fix participant identity and stale-socket cleanup. Only the current authenticated participant socket may mutate a participant, and a stale disconnect must not evict a newer session.
4. Validate all event payloads on the server, including username length, seek range, identifiers, message text, and video ID. Apply consistent limits to REST and socket paths.
5. Security headers, request-size limits, dependency auditing, and structured request timing/status logs are in place. Route these logs into the deployment platform's monitoring and alert on repeated auth failures, rate-limit responses, and invite-code guessing.
6. Verify deployment secret handling and ensure environment files remain ignored and untracked. Rotate any credential that has ever been committed or exposed. Do not place server secrets in Vite variables.

## Evidence and validation

- `client/src/pages/Room.jsx` configures `transports: ["websocket"]` and `reconnectionAttempts: 15`.
- `client/src/pages/Room.jsx` emits a seek from the range `onChange` path in `client/src/components/RoomPlaybackPanel.jsx`.
- `server/socket/registerRoomSocketHandlers.js` reads and saves room documents for socket actions. Playback commands now send compact playback events, while room snapshots are sent when room membership or request state changes. Disconnect cleanup remains delayed for 20 seconds and checks that the participant has not reconnected.
- `server/services/roomHelpers.js` implements `broadcastRoom` as another database read and emits a full sanitized room snapshot.
- `server/routes/roomRoutes.js` protects the room-detail route with authentication, but does not check that the caller is a room participant.
- `server/server.js` allows requests with no Origin, and configures Socket.IO without a shared adapter.
- `server/socket/registerRoomSocketHandlers.js` uses `getClerkUserProfile` in the missing-participant path, while that dependency is absent from the handler's arguments in `server/server.js`.
- `server/socket/registerRoomSocketHandlers.js` now logs chat acceptance without logging message text.
- `server/models/Room.js` keeps participants, requests, and chat in a single MongoDB room document.

Validation performed after the implementation changes: the client production build and ESLint pass. Node syntax checks pass for the changed server files, `npm audit` reports no vulnerabilities, and `git diff --check` passes. Vite still reports a 631 kB LiveKit chunk, which is now downloaded only after a user chooses to join a call. Redis-backed behavior could not be exercised without a Redis service. I did not run the server integration tests because they require configured MongoDB and Clerk services and can make live network/database calls.
