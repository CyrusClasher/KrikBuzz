# Krikbuzz Live — System Architecture

## 1. System Overview & Core Invariants

Krikbuzz Live is a real-time, mobile-first cricket match centre engineered around three strict invariants:

1. **Sub-second fan-out:** Every delivery is persisted and pushed to all connected match subscribers in `< 1s`, completely decoupled from slow LLM calls.
2. **Gap-free, duplicate-free reconnects:** Mobile clients on flaky networks resume from their last processed sequence number (`since=<seq>`) and receive every missed ball in strict order before live events resume.
3. **Zero hallucinated stats:** All cricket mathematics (overs, strike rotation, partnership, CRR, RRR, bowler figures) are computed deterministically from stored deliveries; the LLM only phrases commentary or answers questions strictly from that computed JSON.

---

## 2. High-Level Component Architecture

| Component                          | File(s)                   | Responsibility                                                                                                                                                                                                  |
| :--------------------------------- | :------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Mobile-First Web Client**        | `client/src/App.jsx`      | Renders live scoreboard, current-over ball circles, predictions, leaderboard, moderated chat, and voice-enabled "Ask the match". Manages WebSocket lifecycle, exponential backoff, and `lastSeqRef`.            |
| **REST API & Auth**                | `server/src/app.js`       | Exposes `/api/*` endpoints, JWT Bearer authentication, server-enforced `fan`/`admin` RBAC, sliding-window chat rate limiting (`5 msg / 10s`), and request validation.                                           |
| **WebSocket Hub**                  | `server/src/wsHub.js`     | Manages per-match rooms (`Map<matchId, Set<ws>>`), executes ordered reconnect replay with live-event buffering, and optionally bridges multiple server instances via Redis Pub/Sub.                             |
| **Ball Simulator**                 | `server/src/simulator.js` | Drives the always-live `demo` match (looping 5-over T5 cycles every 3s), manages striker/non-striker rotation, triggers over prediction settlement, and dispatches async AI commentary/summaries.               |
| **Deterministic Scorecard Engine** | `server/src/scorecard.js` | Pure aggregation functions that derive innings totals, legal overs, CRR/RRR, partnership, last wicket, current crease batters, bowler `O / R-W / Econ`, and current-over ball badges from raw `Ball` documents. |
| **AI Service Layer**               | `server/src/ai.js`        | Wraps Google Gemini (`gemini-2.5-flash`) for async ball commentary, two-layer chat moderation, grounded Q&A, and 3-highlight innings summaries—with deterministic fallbacks if the API is unavailable.          |
| **Persistence Layer**              | `server/src/models.js`    | MongoDB + Mongoose schemas with unique indexes enforcing monotonic ball sequences and one-prediction-per-fan-per-over integrity.                                                                                |

---

## 3. Data Flow

### Live Ball Lifecycle

1. `simulator.js` (timer or admin `POST /api/matches/:id/simulate`) resolves the current striker, non-striker, and bowler from the current cycle's deliveries.
2. `Match.findOneAndUpdate({ matchId }, { $inc: { lastSeq: 1 } })` atomically allocates the next strictly increasing integer `seq`.
3. The `Ball` document is inserted into MongoDB (`commentary: ""`).
4. `computeMatchScorecard()` computes the updated live scorecard snapshot.
5. `wsHub.broadcast(matchId, { type: "ball", seq, ball, scorecard })` immediately fans out the event to all connected fans (or publishes to Redis `match:<matchId>`).
6. **Non-blocking post-processing:**
   - If the delivery completes a legal 6-ball over, `settleOverPredictions()` scores all predictions for that `(cycle, innings, over)` and broadcasts `{ type: "leaderboard_updated" }`.
   - `generateBallCommentary(ball)` calls Gemini asynchronously, persists the line to MongoDB, and broadcasts `{ type: "commentary", seq, commentary }` to patch the UI in place.

---

## 4. Data Model & Indexing Strategy

| Collection         | Key Fields                                                                                                                                                                       | Indexes & Guarantees                                                                                                                                               |
| :----------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`users`**        | `email`, `passwordHash`, `name`, `role` (`fan` \| `admin`)                                                                                                                       | `unique(email)` — prevents duplicate accounts; `role` is never accepted from untrusted request bodies.                                                             |
| **`matches`**      | `matchId`, `teamA`, `teamB`, `maxOvers`, `cycle`, `currentInnings`, `lastSeq`                                                                                                    | `unique(matchId)` — `lastSeq` is incremented atomically per ball; `cycle` isolates looping demo matches cleanly.                                                   |
| **`balls`**        | `matchId`, `cycle`, `seq`, `innings`, `over`, `ballInOver`, `legal`, `batsman`, `nonStriker`, `bowler`, `runsOffBat`, `extras`, `extraType`, `totalRuns`, `wicket`, `commentary` | `unique(matchId, seq)` for strict ordering and O(log N) range replays (`seq > since`); `(matchId, cycle, innings, over)` for fast over-lock checks and settlement. |
| **`predictions`**  | `matchId`, `cycle`, `userId`, `innings`, `over`, `bucket` (`0-5` \| `6-10` \| `11+`), `scored`, `points`                                                                         | `unique(matchId, cycle, userId, innings, over)` — database-level guarantee against double predictions even under concurrent requests.                              |
| **`chatmessages`** | `matchId`, `userId`, `userName`, `text`, `createdAt`                                                                                                                             | `index(matchId)` — supports fast recent-history fetches on page load.                                                                                              |

---

## 5. Real-Time Fan-Out & Reconnect Replay Protocol

### Solving the Replay Race Condition

A naive reconnect handler that queries MongoDB for `seq > since` and _then_ subscribes to live broadcasts can drop a ball bowled during the DB query. Conversely, subscribing first and sending immediately can deliver live balls out of order ahead of missed balls.

`wsHub.js` eliminates both failure modes with a per-socket replay state machine:

1. **Attach & Buffer:** On `connection` (`/ws?matchId=<id>&since=<seq>`), the socket immediately joins `rooms.get(matchId)` with `ws._replaying = true` and `ws._buffer = []`.
2. **Intercept Live Events:** While `ws._replaying === true`, `fanOutLocal()` appends any incoming broadcast to `ws._buffer` instead of calling `ws.send()`.
3. **Stream Missed Balls:** The hub queries MongoDB for `{ matchId, seq: { $gt: since } }` sorted ascending by `seq`, sending each ball in order and advancing `lastSentSeq`.
4. **Drain & Deduplicate:** Once the DB cursor finishes, the hub iterates `ws._buffer`, discarding any ball with `seq <= lastSentSeq` and sending the rest in order.
5. **Go Live:** The hub clears `ws._buffer` and sets `ws._replaying = false`. Subsequent broadcasts write directly to the socket.

### Multi-Instance Fan-Out (Redis Pub/Sub)

When `REDIS_URL` is configured, `wsHub.js` opens two dedicated `ioredis` connections (`pub` and `sub`, since a subscribed Redis connection cannot issue publish commands). Every `broadcast()` publishes to `match:<matchId>`, and all server instances subscribed via `psubscribe("match:*")` fan out to their locally attached sockets.

---

## 6. Deterministic Cricket Engine & AI Guardrails

### Cricket Rules (`scorecard.js` & `simulator.js`)

- **Legal vs. Illegal Deliveries:** Only `legal: true` balls increment `legalBalls` (overs = `floor(legalBalls/6).(legalBalls%6)`). Wides do not count as balls faced by the batter; byes/leg-byes do not count against the bowler's runs conceded.
- **Strike Rotation:** `resolveCreaseBatters()` tracks both `striker` and `nonStriker`, swapping them on odd runs crossed and at the end of every 6-legal-ball over, and bringing in the next batter on a wicket.
- **Live Parameters:** Computes `CRR`, `RRR`, `runsNeeded`, `ballsRemaining`, active `partnership`, `lastWicket`, `currentBatters`, `currentBowler` (`overs`, `rw`, `economy`), and `currentOverBalls`.

### Anti-Hallucination Design (`ai.js`)

- **"Ask the match":** Never passes raw ball logs or asks the LLM to count. `app.js` runs `computeMatchScorecard()` first and passes only that exact JSON object to Gemini with explicit instructions to refuse any question not answerable from the JSON.
- **Ball Commentary:** Receives only the single delivery's structured fields and runs off the critical path so LLM latency or outages never stall the scoreboard.
- **Chat Moderation:** Runs a fast local regex filter first, followed by Gemini classification returning structured JSON (`{ allowed, reason }`). Blocked messages return `HTTP 422` and are never persisted or broadcast.

---

## 7. Security & Abuse Prevention

- **Authentication & RBAC:** Passwords are hashed with `bcryptjs` (cost 10). Stateless JWTs (`Bearer` token) carry `{ sub, role, name, email }`. Public signup always assigns `role: "fan"`; admin creation requires a server-side `x-admin-secret` header. `POST /api/matches/:id/simulate` enforces `requireAuth` + `requireAdmin` (`401`/`403`).
- **Prediction Integrity:** Over locking is enforced server-side (`Ball.exists(...)` → `409`), backed by MongoDB's unique compound index (`11000` → `409`).
- **Chat Rate Limiting:** Sliding 10-second window per `userId` caps chat at 5 messages per 10 seconds (`HTTP 429`).

---

## 8. Scaling to 100,000+ Concurrent Fans

### What Breaks First & How to Evolve

| Order | Bottleneck at 100k Fans                          | Root Cause                                                                                                                                                                                 | Production Fix                                                                                                                                                                                                     |
| :---- | :----------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1** | **OS File Descriptors & Single-Node Memory/CPU** | Default `ulimit -n` limits open TCP sockets; each WebSocket holds ~20–50 KB of buffer/state (~2–5 GB at 100k), and one Node event loop saturates serializing/writing 100k frames per ball. | Tune `ulimit -n` / `fs.file-max`, pre-serialize payloads once per match (already done in `fanOutLocal`), and horizontally scale stateless WS gateway nodes behind a `least_conn` load balancer with Redis Pub/Sub. |
| **2** | **Reconnect Thundering Herd on MongoDB**         | A mobile carrier blip during a wicket triggers 30k simultaneous reconnects with `since=<seq>`, hammering MongoDB with 30k range queries in 1 second.                                       | Cache the last ~100 balls per match in an in-memory ring buffer (or Redis Streams / Sorted Set keyed by `seq`) on each gateway so 99% of replays are served from RAM in O(1) without touching MongoDB.             |
| **3** | **Slow Clients & Dead Sockets**                  | Half-open mobile TCP connections leak memory; slow readers bloat `ws.bufferedAmount`.                                                                                                      | Add server-side `ping`/`pong` heartbeats (30s interval) to terminate dead sockets and backpressure checks (`ws.bufferedAmount > HIGH_WATER_MARK`) to drop non-critical chat frames while preserving ball updates.  |
| **4** | **In-Memory Chat Rate Limiter**                  | `chatRateBuckets` is process-local, so users can bypass the 5-msg/10s cap across multiple instances.                                                                                       | Move the sliding-window counter to Redis (atomic Lua script or `ZREMRANGEBYSCORE` + `ZCARD`).                                                                                                                      |
| **5** | **Redis Pub/Sub Fan-Out & Durability**           | Pure Redis Pub/Sub is fire-and-forget and broadcasts every channel event to every subscribed node.                                                                                         | For multi-million-fan scale, upgrade the backplane from Redis Pub/Sub to **Redis Streams**, **NATS JetStream**, or **Kafka** for durable, partitioned fan-out.                                                     |
