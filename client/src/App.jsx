import { useEffect, useRef, useState } from "react";

const API = (import.meta.env.VITE_API_URL || "http://localhost:4000").replace(
  /\/+$/,
  "",
);
const WS_BASE = API.replace(/^http/, "ws");

export default function App() {
  const [token, setToken] = useState(
    () => localStorage.getItem("kb_token") || "",
  );
  const [user, setUser] = useState(() =>
    JSON.parse(localStorage.getItem("kb_user") || "null"),
  );
  const [authMode, setAuthMode] = useState("login");
  const [authForm, setAuthForm] = useState({
    name: "",
    email: "",
    password: "",
  });
  const [authErr, setAuthErr] = useState("");

  const [tab, setTab] = useState("feed");
  const [status, setStatus] = useState("connecting");
  const [scorecard, setScorecard] = useState(null);
  const [balls, setBalls] = useState([]);
  const [summary, setSummary] = useState(null);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chat, setChat] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [chatErr, setChatErr] = useState("");
  const [predMsg, setPredMsg] = useState("");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [asking, setAsking] = useState(false);

  const lastSeqRef = useRef(0);
  const retryRef = useRef(1000);

  const fetchMeta = async () => {
    const [mRes, lRes, cRes] = await Promise.all([
      fetch(`${API}/api/matches`),
      fetch(`${API}/api/matches/demo/leaderboard`),
      fetch(`${API}/api/matches/demo/chat`),
    ]);
    const mData = await mRes.json();
    const demo = mData.matches?.find((m) => m.matchId === "demo");
    if (demo?.scorecard) setScorecard(demo.scorecard);
    setLeaderboard((await lRes.json()).leaderboard || []);
    setChat((await cRes.json()).messages || []);
  };

  useEffect(() => {
    fetchMeta().catch(() => {});
    let ws;
    let timer;
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      setStatus("connecting");
      ws = new WebSocket(
        `${WS_BASE}/ws?matchId=demo&since=${lastSeqRef.current}`,
      );
      ws.onopen = () => {
        setStatus("live");
        retryRef.current = 1000;
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.type === "ball") {
          lastSeqRef.current = Math.max(lastSeqRef.current, msg.seq);
          setBalls((prev) =>
            prev.some((b) => b.seq === msg.seq)
              ? prev
              : [msg.ball, ...prev].slice(0, 80),
          );
          if (msg.scorecard) setScorecard(msg.scorecard);
        } else if (msg.type === "commentary") {
          setBalls((prev) =>
            prev.map((b) =>
              b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b,
            ),
          );
        } else if (msg.type === "chat") {
          setChat((prev) => [...prev, msg.message].slice(-60));
        } else if (msg.type === "leaderboard_updated") {
          fetch(`${API}/api/matches/demo/leaderboard`)
            .then((r) => r.json())
            .then((d) => setLeaderboard(d.leaderboard || []));
        } else if (msg.type === "innings_summary") {
          setSummary(msg);
        }
      };
      ws.onclose = () => {
        if (unmounted) return;
        setStatus("reconnecting");
        timer = setTimeout(connect, retryRef.current);
        retryRef.current = Math.min(retryRef.current * 2, 10000);
      };
    };

    connect();
    return () => {
      unmounted = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, []);

  const submitAuth = async (e) => {
    e.preventDefault();
    setAuthErr("");
    const res = await fetch(`${API}/api/auth/${authMode}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(authForm),
    });
    const data = await res.json();
    if (!res.ok) return setAuthErr(data.error || "Auth failed");
    localStorage.setItem("kb_token", data.token);
    localStorage.setItem("kb_user", JSON.stringify(data.user));
    setToken(data.token);
    setUser(data.user);
  };

  const submitPrediction = async (bucket) => {
    if (!token) return setPredMsg("Log in to submit predictions.");
    if (scorecard?.nextPredictableOver == null)
      return setPredMsg("No upcoming over available.");
    setPredMsg("");
    const res = await fetch(`${API}/api/matches/demo/predictions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        innings: scorecard.currentInnings,
        over: scorecard.nextPredictableOver,
        bucket,
      }),
    });
    const data = await res.json();
    setPredMsg(
      res.ok
        ? `Locked ${bucket} for Over ${scorecard.nextPredictableOver + 1}!`
        : data.error,
    );
  };

  const sendChat = async (e) => {
    e.preventDefault();
    if (!token || !chatInput.trim()) return;
    setChatErr("");
    const res = await fetch(`${API}/api/matches/demo/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ text: chatInput }),
    });
    const data = await res.json();
    if (!res.ok) return setChatErr(data.error || "Failed to send");
    setChatInput("");
  };

  const askMatch = async (e) => {
    e.preventDefault();
    if (!question.trim()) return;
    setAsking(true);
    setAnswer("");
    try {
      const res = await fetch(`${API}/api/matches/demo/ask`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question }),
      });
      const data = await res.json();
      setAnswer(data.answer || data.error);
    } finally {
      setAsking(false);
    }
  };

  const startVoiceAsk = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return setAnswer("Voice input not supported in this browser.");
    const rec = new SR();
    rec.lang = "en-IN";
    rec.onresult = (ev) => setQuestion(ev.results[0][0].transcript);
    rec.start();
  };

  const ballCircleStyle = (b) => {
    let bg = "#1e3a5f";
    if (b.wicket) bg = "#d92d20";
    else if (b.runsOffBat === 6) bg = "#16a34a";
    else if (b.runsOffBat === 4) bg = "#2563eb";
    else if (b.extraType !== "none") bg = "#d97706";
    return {
      width: 30,
      height: 30,
      borderRadius: "50%",
      background: bg,
      color: "#fff",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      fontSize: 11,
      fontWeight: 700,
    };
  };

  const activeInn = scorecard
    ? scorecard.currentInnings === 1
      ? scorecard.innings1
      : scorecard.innings2
    : null;

  return (
    <main
      style={{
        maxWidth: 480,
        margin: "0 auto",
        fontFamily: "system-ui, sans-serif",
        padding: 12,
      }}
    >
      {/*
      <header
        style={{
          background: "#0b1f3a",
          color: "#fff",
          borderRadius: 12,
          padding: 14,
          marginBottom: 12,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: 12,
          }}
        >
          <strong>KRIKBUZZ LIVE</strong>
          <span role="status" aria-live="polite">
            {status === "live" ? "● LIVE" : `◌ ${status.toUpperCase()}`}
          </span>
        </div>
        {activeInn ? (
          <div style={{ marginTop: 8 }} aria-live="polite">
            <div style={{ fontSize: 28, fontWeight: 700 }}>
              {activeInn.team} {activeInn.runs}/{activeInn.wickets}
            </div>
            <div style={{ fontSize: 13, opacity: 0.9 }}>
              Overs: {activeInn.overs} / {scorecard.maxOvers} · CRR:{" "}
              {activeInn.runRate}
              {scorecard.target ? ` · Target: ${scorecard.target}` : ""}
            </div>
          </div>
        ) : (
          <p>Loading match scorecard...</p>
        )}
      </header>
      */}
      <header
        style={{
          background: "#0b1f3a",
          color: "#fff",
          borderRadius: 12,
          padding: 14,
          marginBottom: 12,
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: 11,
            opacity: 0.85,
            marginBottom: 10,
          }}
        >
          <strong>KRIKBUZZ LIVE</strong>
          <span role="status" aria-live="polite">
            {status === "live" ? "● LIVE" : `◌ ${status.toUpperCase()}`}
          </span>
        </div>

        {scorecard && activeInn ? (
          <div aria-live="polite">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: 8,
              }}
            >
              <div style={{ textAlign: "left" }}>
                <div style={{ fontSize: 15, fontWeight: 700 }}>
                  {scorecard.teamA}
                </div>
                <div style={{ fontSize: 22, fontWeight: 800 }}>
                  {scorecard.innings1.runs}/{scorecard.innings1.wickets}
                </div>
                <div style={{ fontSize: 12, opacity: 0.85 }}>
                  ({scorecard.innings1.overs} ov)
                </div>
              </div>

              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: 15, fontWeight: 700 }}>
                  {scorecard.teamB}
                </div>
                {scorecard.currentInnings === 1 ? (
                  <div style={{ fontSize: 13, opacity: 0.8, marginTop: 6 }}>
                    Yet to bat
                  </div>
                ) : (
                  <>
                    <div style={{ fontSize: 22, fontWeight: 800 }}>
                      {scorecard.innings2.runs}/{scorecard.innings2.wickets}
                    </div>
                    <div style={{ fontSize: 12, opacity: 0.85 }}>
                      ({scorecard.innings2.overs} ov)
                    </div>
                  </>
                )}
              </div>
            </div>

            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: 10,
                fontSize: 12,
                marginTop: 10,
                paddingTop: 8,
                borderTop: "1px solid rgba(255,255,255,0.15)",
              }}
            >
              <span>
                CRR: <strong>{scorecard.crr}</strong>
              </span>
              {scorecard.rrr !== null && (
                <span>
                  RRR: <strong>{scorecard.rrr}</strong>
                </span>
              )}
              {scorecard.target !== null && (
                <span>
                  Need <strong>{scorecard.runsNeeded}</strong> off{" "}
                  <strong>{scorecard.ballsRemaining}</strong>
                </span>
              )}
              <span>
                P&apos;ship:{" "}
                <strong>
                  {activeInn.partnership.runs} ({activeInn.partnership.balls})
                </strong>
              </span>
            </div>

            {activeInn.lastWicket && (
              <div style={{ fontSize: 11, opacity: 0.85, marginTop: 4 }}>
                Last Wkt: {activeInn.lastWicket.batsman}{" "}
                {activeInn.lastWicket.runs}({activeInn.lastWicket.balls}){" "}
                {activeInn.lastWicket.wicketType} b{" "}
                {activeInn.lastWicket.bowler}
              </div>
            )}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: 8,
                marginTop: 10,
                paddingTop: 8,
                borderTop: "1px solid rgba(255,255,255,0.15)",
                fontSize: 12,
              }}
            >
              <div>
                <div style={{ fontSize: 10, opacity: 0.7, marginBottom: 4 }}>
                  BATTERS
                </div>
                {activeInn.currentBatters.map((bt) => (
                  <div
                    key={bt.name}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 2,
                    }}
                  >
                    <span>
                      {bt.name}
                      {bt.onStrike ? "*" : ""}
                    </span>
                    <span>
                      <strong>{bt.runs}</strong>({bt.balls})
                    </span>
                  </div>
                ))}
              </div>

              <div>
                <div style={{ fontSize: 10, opacity: 0.7, marginBottom: 4 }}>
                  BOWLER (O · R-W · ECON)
                </div>
                {activeInn.currentBowler ? (
                  <div
                    style={{ display: "flex", justifyContent: "space-between" }}
                  >
                    <span>{activeInn.currentBowler.name}</span>
                    <span>
                      {activeInn.currentBowler.overs} ·{" "}
                      {activeInn.currentBowler.rw} ·{" "}
                      {activeInn.currentBowler.economy}
                    </span>
                  </div>
                ) : (
                  <span style={{ opacity: 0.7 }}>—</span>
                )}
              </div>
            </div>

            <div
              style={{
                marginTop: 10,
                paddingTop: 8,
                borderTop: "1px solid rgba(255,255,255,0.15)",
              }}
            >
              <div style={{ fontSize: 10, opacity: 0.7, marginBottom: 6 }}>
                THIS OVER
              </div>
              <div
                style={{
                  display: "flex",
                  gap: 6,
                  flexWrap: "wrap",
                  minHeight: 30,
                }}
              >
                {activeInn.currentOverBalls.length === 0 ? (
                  <span style={{ fontSize: 12, opacity: 0.7 }}>
                    New over starting...
                  </span>
                ) : (
                  activeInn.currentOverBalls.map((b) => (
                    <span key={b.seq} style={ballCircleStyle(b)}>
                      {b.label}
                    </span>
                  ))
                )}
              </div>
            </div>
          </div>
        ) : (
          <p>Loading match scorecard...</p>
        )}
      </header>
      {!user ? (
        <form
          onSubmit={submitAuth}
          style={{
            display: "grid",
            gap: 6,
            marginBottom: 12,
            padding: 10,
            border: "1px solid #ddd",
            borderRadius: 8,
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <strong>
              {authMode === "login" ? "Fan Login" : "Fan Sign Up"}
            </strong>
            <button
              type="button"
              onClick={() =>
                setAuthMode(authMode === "login" ? "signup" : "login")
              }
            >
              Switch to {authMode === "login" ? "Sign Up" : "Login"}
            </button>
          </div>
          {authMode === "signup" && (
            <input
              placeholder="Name"
              required
              value={authForm.name}
              onChange={(e) =>
                setAuthForm({ ...authForm, name: e.target.value })
              }
            />
          )}
          <input
            type="email"
            placeholder="Email"
            required
            value={authForm.email}
            onChange={(e) =>
              setAuthForm({ ...authForm, email: e.target.value })
            }
          />
          <input
            type="password"
            placeholder="Password"
            required
            value={authForm.password}
            onChange={(e) =>
              setAuthForm({ ...authForm, password: e.target.value })
            }
          />
          {authErr && (
            <span role="alert" style={{ color: "crimson", fontSize: 12 }}>
              {authErr}
            </span>
          )}
          <button type="submit">
            {authMode === "login" ? "Log In" : "Create Account"}
          </button>
        </form>
      ) : (
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: 13,
            marginBottom: 10,
          }}
        >
          <span>
            Signed in as <strong>{user.name}</strong> ({user.role})
          </span>
          <button
            onClick={() => {
              localStorage.clear();
              setToken("");
              setUser(null);
            }}
          >
            Logout
          </button>
        </div>
      )}

      {summary && (
        <section
          style={{
            background: "#f4f8ff",
            padding: 10,
            borderRadius: 8,
            marginBottom: 10,
          }}
        >
          <strong>
            Innings {summary.innings} Highlights ({summary.team})
          </strong>
          <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
            {summary.highlights.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        </section>
      )}

      <nav
        role="tablist"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(4, 1fr)",
          gap: 6,
          marginBottom: 12,
        }}
      >
        {["feed", "predict", "chat", "ask"].map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            style={{ padding: 8, fontWeight: tab === t ? 700 : 400 }}
          >
            {t.toUpperCase()}
          </button>
        ))}
      </nav>

      {tab === "feed" && (
        <section aria-label="Ball by ball feed">
          {balls.length === 0 ? (
            <p>Waiting for next delivery...</p>
          ) : (
            balls.map((b) => (
              <article
                key={b.seq}
                style={{ borderBottom: "1px solid #eee", padding: "8px 0" }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontWeight: 600,
                  }}
                >
                  <span>
                    {b.over}.{b.ballInOver} · {b.bowler} to {b.batsman}
                  </span>
                  <span>
                    {b.wicket
                      ? "W"
                      : `${b.totalRuns}${b.extraType !== "none" ? ` (${b.extraType})` : ""}`}
                  </span>
                </div>
                <p style={{ margin: "4px 0 0", fontSize: 13, color: "#333" }}>
                  {b.commentary || "Generating commentary..."}
                </p>
              </article>
            ))
          )}
        </section>
      )}

      {tab === "predict" && (
        <section>
          <p>
            Predict runs in Over {(scorecard?.nextPredictableOver ?? 0) + 1} (10
            pts exact, 3 pts adjacent):
          </p>
          <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
            {["0-5", "6-10", "11+"].map((b) => (
              <button
                key={b}
                onClick={() => submitPrediction(b)}
                style={{ flex: 1, padding: 10 }}
              >
                {b}
              </button>
            ))}
          </div>
          {predMsg && <p role="status">{predMsg}</p>}
          <h3>Leaderboard</h3>
          {leaderboard.length === 0 ? (
            <p>No scores yet.</p>
          ) : (
            <ol>
              {leaderboard.map((r) => (
                <li key={r.userId}>
                  {r.name} — {r.points} pts ({r.predictions} picks)
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {tab === "chat" && (
        <section>
          <div
            style={{
              height: 260,
              overflowY: "auto",
              border: "1px solid #eee",
              padding: 8,
              marginBottom: 8,
            }}
          >
            {chat.length === 0 ? (
              <p>No messages yet.</p>
            ) : (
              chat.map((m, i) => (
                <div key={m.id || i} style={{ marginBottom: 6 }}>
                  <strong>{m.userName}:</strong> {m.text}
                </div>
              ))
            )}
          </div>
          <form onSubmit={sendChat} style={{ display: "flex", gap: 6 }}>
            <input
              style={{ flex: 1 }}
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              placeholder={user ? "Say something..." : "Log in to chat"}
              disabled={!user}
            />
            <button type="submit" disabled={!user}>
              Send
            </button>
          </form>
          {chatErr && (
            <p role="alert" style={{ color: "crimson", fontSize: 12 }}>
              {chatErr}
            </p>
          )}
        </section>
      )}

      {tab === "ask" && (
        <section>
          <form
            onSubmit={askMatch}
            style={{ display: "flex", gap: 6, marginBottom: 8 }}
          >
            <input
              style={{ flex: 1 }}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Who is the top scorer?"
            />
            <button
              type="button"
              onClick={startVoiceAsk}
              aria-label="Voice input"
            >
              🎤
            </button>
            <button type="submit" disabled={asking}>
              {asking ? "..." : "Ask"}
            </button>
          </form>
          {answer && (
            <p style={{ background: "#f7f7f7", padding: 10, borderRadius: 8 }}>
              {answer}
            </p>
          )}
        </section>
      )}
    </main>
  );
}
