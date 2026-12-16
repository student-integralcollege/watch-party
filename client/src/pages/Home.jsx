import { useState } from "react";
import {
  SignedIn,
  SignedOut,
  SignInButton,
  SignUpButton,
  UserButton,
  useAuth,
  useUser,
} from "@clerk/clerk-react";
import { BACKEND_URL } from "../utils/config";

function Home({ initialRoomCode = "", onEnterRoom }) {
  const { isSignedIn, getToken } = useAuth();
  const { user } = useUser();

  const [username, setUsername] = useState(() => {
    return localStorage.getItem("watchparty_username");
  });
  const [roomCode, setRoomCode] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  const clerkFallbackName =
    isSignedIn && user
      ? user.fullName ||
        user.username ||
        user.firstName ||
        user.primaryEmailAddress?.emailAddress?.split("@")[0] ||
        ""
      : "";

  const effectiveUsername =
    username !== null && username !== "" ? username : clerkFallbackName;
  const effectiveRoomCode = roomCode !== null ? roomCode : initialRoomCode;

  // Persist username in local storage
  function handleUsernameChange(val) {
    setUsername(val);
    localStorage.setItem("watchparty_username", val);
  }

  // CREATE ROOM
  async function handleCreateRoom() {
    setErrorMessage("");
    if (!isSignedIn) {
      setErrorMessage("Please sign in first to create a room.");
      return;
    }

    const trimmedUser = effectiveUsername.trim();
    if (!trimmedUser) {
      setErrorMessage("Please enter your username first!");
      return;
    }

    try {
      setLoading(true);
      const token = await getToken();
      if (!token) {
        throw new Error("Could not retrieve session token. Please sign in again.");
      }

      const response = await fetch(`${BACKEND_URL}/api/rooms`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          username: trimmedUser,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Could not create room");
      }

      onEnterRoom({
        roomId: data.room.roomId,
        participant: data.participant,
        initialRoom: data.room,
      });
    } catch (error) {
      console.error(error);
      setErrorMessage(error.message);
    } finally {
      setLoading(false);
    }
  }

  // JOIN ROOM
  async function handleJoinRoom() {
    setErrorMessage("");
    if (!isSignedIn) {
      setErrorMessage("Please sign in first to join a room.");
      return;
    }

    const trimmedUser = effectiveUsername.trim();
    const trimmedCode = effectiveRoomCode.trim();

    if (!trimmedUser) {
      setErrorMessage("Please enter your username first!");
      return;
    }

    if (!trimmedCode) {
      setErrorMessage("Please enter a room code!");
      return;
    }

    try {
      setLoading(true);
      const token = await getToken();
      if (!token) {
        throw new Error("Could not retrieve session token. Please sign in again.");
      }

      const response = await fetch(
        `${BACKEND_URL}/api/rooms/${trimmedCode}/join`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            username: trimmedUser,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Could not join room");
      }

      onEnterRoom({
        roomId: data.room.roomId,
        participant: data.participant,
        initialRoom: data.room,
      });
    } catch (error) {
      console.error(error);
      setErrorMessage(error.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="home">
      <nav className="navbar">
        <div>
          <h2>WatchParty</h2>
        </div>

        <div className="navbar-actions">
          <p className="navbar-tagline">Watch together, anywhere.</p>
          <SignedOut>
            <SignInButton mode="modal">
              <button type="button" className="auth-btn-secondary">
                Sign In
              </button>
            </SignInButton>
            <SignUpButton mode="modal">
              <button type="button" className="auth-btn-primary">
                Sign Up
              </button>
            </SignUpButton>
          </SignedOut>
          <SignedIn>
            <UserButton />
          </SignedIn>
        </div>
      </nav>

      {errorMessage && (
        <div
          style={{
            maxWidth: "650px",
            margin: "24px auto 0",
            padding: "14px 18px",
            background: "rgba(239, 68, 68, 0.15)",
            border: "1px solid #ef4444",
            borderRadius: "10px",
            color: "#fca5a5",
            textAlign: "center",
            fontSize: "14px",
          }}
        >
          {errorMessage}
        </div>
      )}

      {initialRoomCode && (
        <div
          style={{
            maxWidth: "650px",
            margin: "20px auto 0",
            padding: "12px 18px",
            background: "rgba(124, 58, 237, 0.15)",
            border: "1px solid #7c3aed",
            borderRadius: "10px",
            color: "#c4b5fd",
            textAlign: "center",
            fontSize: "14px",
          }}
        >
          You are invited to join room: <strong>{initialRoomCode}</strong>.{" "}
          {isSignedIn
            ? "Enter your display name to hop in!"
            : "Sign in to join the party!"}
        </div>
      )}

      <section className="hero">
        <h1>Movies are better together.</h1>

        <p>
          Create a room, invite your friends, and watch
          YouTube videos together in real time.
        </p>

        <SignedIn>
          <input
            type="text"
            placeholder="Enter your display name"
            value={effectiveUsername}
            onChange={(e) => handleUsernameChange(e.target.value)}
            className="username-input"
            autoFocus={!initialRoomCode}
          />
        </SignedIn>

        <SignedOut>
          <div className="auth-gate-card">
            <p>Sign in with your account to create or join a WatchParty room.</p>
            <div className="auth-gate-actions">
              <SignInButton mode="modal">
                <button type="button" className="auth-btn-primary">
                  Sign In to Continue
                </button>
              </SignInButton>
              <SignUpButton mode="modal">
                <button type="button" className="auth-btn-secondary">
                  Create Account
                </button>
              </SignUpButton>
            </div>
          </div>
        </SignedOut>
      </section>

      <SignedIn>
        <section className="room-actions">
          <div className="room-card">
            <h2>Create a Room</h2>

            <p>
              Start a watch party and invite your friends
              to watch together.
            </p>

            <button onClick={handleCreateRoom} disabled={loading}>
              {loading ? "Please wait..." : "Create Room"}
            </button>
          </div>

          <div className="room-card">
            <h2>Join a Room</h2>

            <p>
              Have a room code? Enter it below and join your friends.
            </p>

            <input
              type="text"
              placeholder="Enter room code"
              value={effectiveRoomCode}
              onChange={(e) => setRoomCode(e.target.value)}
            />

            <button onClick={handleJoinRoom} disabled={loading}>
              {loading ? "Please wait..." : "Join Room"}
            </button>
          </div>
        </section>
      </SignedIn>
    </main>
  );
}

export default Home;
