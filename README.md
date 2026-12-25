# Krikbuzz Live

A real-time, mobile-first cricket match centre designed for high-concurrency live matches.

Krikbuzz Live delivers live scores, ball-by-ball updates, match predictions, fan chat, and AI-powered insights. Every delivery is persisted with a monotonically increasing sequence number and broadcast to connected clients in under a second. Its gap-free reconnection mechanism ensures that fans can recover missed updates without duplicates, even on unreliable mobile networks.

## Features

### 1. Real-Time Scoreboard & Ball-by-Ball Updates

- Displays both teams side-by-side, including a `Yet to bat` state during the first innings.
- Tracks runs, wickets, legal overs, Current Run Rate (CRR), Required Run Rate (RRR), target, and runs needed.
- Displays active striker and non-striker with automatic strike rotation.
- Tracks current partnership and last wicket.
- Displays current bowler statistics (`Overs · Runs-Wickets · Economy`).
- Provides live ball-by-ball updates with ball indicators that reset at the beginning of each over.

### 2. Gap-Free WebSocket Reconnection

- Clients maintain a `lastSeq` value representing the latest processed delivery.
- Reconnects using `/ws?matchId=<id>&since=<seq>` with exponential backoff.
- The server buffers incoming live deliveries while replaying missed database records.
- Deduplicates updates using sequence numbers before resuming the live stream.
- Guarantees ordered, duplicate-free delivery during reconnection.

### 3. Always-Live Demo Simulator

- Runs a continuously looping demo match (`demo`) featuring T5 (5-over) cricket.
- Automatically generates one delivery every 3 seconds.
- Supports administrator-triggered manual simulation through `POST /api/matches/:id/simulate`.

### 4. Over Predictions & Live Leaderboard

- Fans predict the total runs scored in the upcoming over using three buckets:
  - `0–5`
  - `6–10`
  - `11+`
- Predictions automatically lock when the over begins.
- Enforces one prediction per fan per innings and over using a MongoDB unique compound index.
- Automatically evaluates predictions at the end of each over.
- Scoring system:
  - **10 points:** Exact prediction.
  - **3 points:** Adjacent prediction.
  - **0 points:** Incorrect prediction.
- Displays a live leaderboard ranked by accumulated points.

### 5. Moderated Fan Chat

- Provides real-time match-specific chat.
- Implements sliding-window rate limiting: 5 messages per 10 seconds.
- Rejects excessive requests with `HTTP 429 Too Many Requests`.
- Uses two-layer AI and regex-based abuse moderation.
- Rejects messages that violate moderation rules with `HTTP 422 Unprocessable Entity`.

### 6. Grounded AI Features (Google Gemini)

- **AI Ball-by-Ball Commentary:** Generates asynchronous, one-line commentary for each delivery without blocking the live scoring pipeline.
- **Ask the Match:** Allows fans to ask questions about the ongoing match, with optional voice input through the Web Speech API.
  - Answers are grounded strictly in deterministically computed scorecard JSON.
  - Does not invent statistics or match events.
  - Refuses questions that cannot be answered using available match data.
- **AI Innings Summary:** Automatically generates a three-highlight summary when an innings concludes.

### 7. Horizontal WebSocket Scaling

- Supports optional Redis Pub/Sub through `REDIS_URL`.
- Enables broadcasting deliveries, commentary, and chat messages across multiple server instances.
- Allows WebSocket gateways to scale independently behind a load balancer.

---

## Tech Stack

| Layer | Technologies |
|---|---|
| Frontend | React, Vite, Native WebSocket API, Web Speech API |
| Backend | Node.js, Express.js, Native `ws`, JWT (`jsonwebtoken`), `bcryptjs` |
| Database | MongoDB, Mongoose |
| Scaling (Optional) | Redis, `ioredis`, Pub/Sub |
| AI / LLM | Google Gemini (`@google/genai`, `gemini-2.5-flash`) with deterministic fallbacks |
| Testing | Vitest, Supertest, `ws` |

---

## Project Structure

```text
krikbuzz-live/
├── server/
│   ├── package.json
│   ├── .env.example
│   ├── src/
│   │   ├── models.js       # Mongoose schemas and unique indexes
│   │   ├── scorecard.js    # Deterministic cricket statistics and calculations
│   │   ├── ai.js           # AI commentary, Q&A, moderation, and innings summaries
│   │   ├── wsHub.js        # WebSocket hub, replay buffer, and Redis Pub/Sub
│   │   ├── simulator.js    # Demo match engine and prediction settlement
│   │   ├── app.js          # Express API, authentication, and rate limiting
│   │   └── index.js        # HTTP and WebSocket server bootstrap
│   └── tests/
│       └── contract.test.js
│
└── client/
    ├── package.json
    └── src/
        └── App.jsx         # Mobile-first match centre UI
```

---

## Getting Started

### Prerequisites

Ensure the following are installed and configured:

- **Node.js:** Version 18 or later.
- **MongoDB:** A locally running instance or a MongoDB Atlas connection URI.
- **Redis (Optional):** Required for multi-instance WebSocket scaling.
- **Google Gemini API Key (Optional):** AI features use deterministic fallback templates when the key is not configured.

### 1. Clone the Repository

```bash
git clone <your-repository-url>
cd krikbuzz-live
```

### 2. Backend Setup

Navigate to the server directory:

```bash
cd server
```

Install dependencies and configure environment variables:

```bash
cp .env.example .env
npm install
```

Update `server/.env` with your configuration:

```env
PORT=4000

MONGO_URI=mongodb://127.0.0.1:27017/krikbuzz

JWT_SECRET=change-this-secret
ADMIN_SECRET=krikbuzz-admin-key

GEMINI_API_KEY=your-gemini-api-key

REDIS_URL=
```

Start the backend development server:

```bash
npm run dev
```

The backend API will be available at:

```text
http://localhost:4000
```

### 3. Frontend Setup

Open another terminal and navigate to the client directory:

```bash
cd client
npm install
```

If the backend is running on a custom host or port, configure `client/.env`:

```env
VITE_API_URL=http://localhost:4000
```

Start the frontend development server:

```bash
npm run dev
```

Open the local URL provided by Vite to access Krikbuzz Live.

---

## API & WebSocket Contract

### REST API

| Method | Endpoint | Authentication | Description |
|---|---|---|---|
| `GET` | `/api/health` | Public | Returns server health status: `{ "status": "ok" }`. |
| `POST` | `/api/auth/signup` | Public | Registers a user using `{ email, password, name }` and returns `{ token, user }`. Requires the `x-admin-secret` header for admin registration. |
| `POST` | `/api/auth/login` | Public | Authenticates a user using `{ email, password }` and returns `{ token, user }`. |
| `GET` | `/api/matches` | Public | Lists available matches with computed live scorecards. |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | Returns all deliveries with sequence numbers greater than the supplied sequence. |
| `POST` | `/api/matches/:id/predictions` | Bearer Token | Submits `{ innings, over, bucket }`, where `bucket` is `0-5`, `6-10`, or `11+`. Predictions lock when the over begins. |
| `GET` | `/api/matches/:id/leaderboard` | Public | Returns the live prediction leaderboard sorted by points. |
| `GET` | `/api/matches/:id/chat` | Public | Retrieves the latest 50 match chat messages. |
| `POST` | `/api/matches/:id/chat` | Bearer Token | Submits `{ text }`. Enforces rate limiting (`429`) and AI moderation (`422`). |
| `POST` | `/api/matches/:id/ask` | Public | Accepts `{ question }` and returns an answer grounded in stored match data. |
| `POST` | `/api/matches/:id/simulate` | Admin | Manually generates the next delivery. Returns `403` for fan-role users. |

### WebSocket API

**Endpoint:**

```text
ws://localhost:4000/ws?matchId=<id>&since=<seq>
```

Authentication: Public.

The WebSocket connection streams the following event types:

| Event | Description |
|---|---|
| `ball` | New delivery, including `seq`, `ball`, and updated `scorecard`. |
| `commentary` | Asynchronously generated AI commentary for a delivery. |
| `chat` | New match chat message. |
| `leaderboard_updated` | Updated prediction leaderboard. |
| `innings_summary` | AI-generated three-highlight innings summary. |

The `since` parameter allows clients to resume from their last successfully processed delivery.

---

## Running Tests

Execute the test suite from the server directory:

```bash
cd server
npm test
```

The contract tests in `server/tests/contract.test.js` cover:

- **Health Check & Authentication:** Health endpoint, JWT signup/login, and server-side admin versus fan role enforcement.
- **Concurrent WebSocket Delivery:** 50 concurrent WebSocket clients receiving a simulated delivery in under one second.
- **Reconnect Replay:** Verifies that reconnecting with `since=1` correctly delivers the missed sequence `2` in order.
- **Chat Moderation:** Verifies abusive message rejection (`HTTP 422`) and rate limiting after 5 messages within 10 seconds (`HTTP 429`).
- **Prediction Scoring:** Validates exact, adjacent, and incorrect prediction scoring (`10 / 3 / 0` points).

---

## Architecture & Design Decisions

### 1. Race-Condition-Safe Reconnection

A common challenge in real-time systems is ensuring that no updates are lost or duplicated when a client reconnects while new events are being generated.

Krikbuzz Live addresses this using a buffered replay mechanism:

1. When a WebSocket client connects, it joins the corresponding match room with `_replaying = true`.
2. The server queries MongoDB for all deliveries with `seq > since`.
3. Any new live deliveries arriving during the database replay are temporarily buffered.
4. Once historical records have been sent, the server drains the buffered events.
5. Events with sequence numbers less than or equal to `lastSentSeq` are discarded.
6. The server resumes normal live broadcasting.

This approach ensures ordered, duplicate-free delivery across the replay-to-live transition.

### 2. AI Anti-Hallucination Guardrails

AI-generated responses must not become a source of truth for match statistics.

Krikbuzz Live separates deterministic computation from language generation:

1. `computeMatchScorecard()` calculates match statistics in JavaScript.
2. The resulting structured scorecard JSON is passed to Gemini.
3. Gemini generates commentary, answers questions, or summarizes innings using the supplied data.
4. Questions that cannot be answered from the available information are refused.
5. Deterministic fallback templates maintain basic functionality when the Gemini API is unavailable.

This keeps score calculations independent of LLM output and reduces the risk of fabricated match information.

### 3. Scaling Towards 100,000 Concurrent Fans

Supporting a large number of simultaneous WebSocket connections introduces several infrastructure bottlenecks.

At approximately 100,000 concurrent connections, the primary challenges include:

- Operating system file descriptor limits.
- Single-node event-loop and message serialization overhead.
- Database pressure from concurrent reconnect and replay requests.
- Reconnection spikes (thundering herd problem).
- Increased message fan-out and network bandwidth consumption.

The architecture supports a horizontal scaling strategy:

- **Stateless WebSocket Gateways:** Run multiple WebSocket server instances behind a load balancer.
- **Redis Pub/Sub:** Distribute deliveries, commentary, and chat events across server instances.
- **Recent-Event Buffering:** Use an in-memory or Redis-backed ring buffer to serve recent delivery replays efficiently.
- **Distributed Rate Limiting:** Use a Redis-backed sliding-window limiter to enforce chat limits across instances.

These components provide a foundation for scaling beyond a single server instance while keeping live match updates consistent.

---

## Future Improvements

Potential areas for further development include:

- Redis-backed replay buffers for distributed WebSocket gateways.
- Distributed connection management and presence tracking.
- Improved observability through structured logging and metrics.
- Load testing with larger numbers of concurrent WebSocket clients.
- More comprehensive innings, match-state, and edge-case testing.

---

## License

This project is available under the license specified in the repository.
