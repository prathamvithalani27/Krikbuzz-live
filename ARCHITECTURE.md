# Krikbuzz Live Architecture

Krikbuzz Live serves an original, looping cricket simulation. A single Node.js 24 process runs the simulator, serves the React match centre, handles the REST API and fans out updates over WebSockets. Supabase PostgreSQL stores match state and fan activity. Google Gemini supports chat moderation, delivery commentary and Ask the Match.

## System diagram

```mermaid
flowchart LR
    Browser[React and Vite match centre]
    DB[(Supabase PostgreSQL)]
    Gemini[Google Gemini]

    subgraph Render[One Node.js service on Render]
        HTTP[Express SPA and REST API]
        WS[ws subscriptions and replay]
        Timer[Three-second simulator timer]
        Writer[Serialized delivery writer]
        Events[In-process committed events]
        Worker[Bounded commentary worker and LRU]
        AI[Shared Gemini client and quotas]

        HTTP -->|Authorized admin step| Writer
        Timer --> Writer
        Writer -->|After commit| Events
        HTTP -->|Accepted chat| Events
        Events --> WS
        Events -->|Committed ball| Worker
        Worker -->|Saved commentary| Events
        HTTP -->|Moderation and Ask| AI
        Worker -->|Cache miss| AI
    end

    Browser <-->|HTTPS and JSON| HTTP
    Browser <-->|WSS delivery stream| WS
    HTTP -->|Verified TLS queries| DB
    Writer -->|Atomic delivery and settlement| DB
    WS -->|Replay and rankings| DB
    Worker -->|Persist by match and sequence| DB
    AI <-->|Structured JSON over HTTPS| Gemini
```

The browser builds its live view from one bounded REST snapshot and incremental updates. React holds the scorecard, recent deliveries, started overs, chat and rankings in reducer state. PostgreSQL supplies the authoritative snapshot and replay history. The same origin serves the static app, API and WebSocket endpoint. [App wiring](backend/src/app.js) · [Browser state](frontend/src/lib/matchState.js)

## Database diagram

```mermaid
erDiagram
    USERS ||--o{ PREDICTIONS : submits
    USERS ||--o{ CHAT_MESSAGES : authors
    MATCHES ||--o{ BALLS : contains
    MATCHES ||--o{ PREDICTIONS : accepts
    MATCHES ||--o{ CHAT_MESSAGES : hosts

    USERS {
        integer id PK
        text name
        text email UK
        text password_hash
        text role
    }
    MATCHES {
        text id PK
        text title
        text team_a
        text team_b
        text status
        integer cycle_id
        integer last_seq
    }
    BALLS {
        bigint id PK
        text match_id FK
        integer cycle_id
        integer seq
        integer innings
        integer over_number
        integer ball_in_over
        integer runs_batter
        integer runs_extras
        boolean is_legal
        boolean is_wicket
        text commentary
    }
    PREDICTIONS {
        integer id PK
        text match_id FK
        integer user_id FK
        integer cycle_id
        integer innings
        integer over_number
        text bucket
        integer actual_runs
        text actual_bucket
        smallint points
        text status
        timestamptz settled_at
    }
    CHAT_MESSAGES {
        integer id PK
        text match_id FK
        integer user_id FK
        text text
        timestamptz created_at
    }
```

The diagram shows the columns relevant to the flows below. `balls` enforces uniqueness on `(match_id, seq)`. `predictions` allows one entry per `(match_id, cycle_id, innings, over_number, user_id)` and constrains which settlement fields may be present. Indexes support queries by cycle and over, per-fan predictions, and chat history. The active cycle is stored on `matches`. A rollover increments `cycle_id` and continues the same delivery sequence while preserving earlier rows.

All five tables enable row-level security and revoke direct grants from public client roles. Express uses a server-side PostgreSQL role over certificate-verified TLS. SQL migrations establish the schema, and the demo seed inserts the match only when it is absent. [Migrations](supabase/migrations) · [Demo seed](supabase/seed.sql) · [Database connection](backend/src/config/db.js)

## Authentication and authorization

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as Express authentication
    participant D as PostgreSQL

    alt Sign up
        B->>A: POST /api/auth/signup
        A->>A: Validate input and hash password with bcrypt
        A->>D: Insert user with the default fan role
    else Log in
        B->>A: POST /api/auth/login
        A->>D: Look up normalized email
        A->>A: Compare password with bcrypt hash
    end
    A-->>B: Return user and one-day JWT on success
    B->>B: Save session in local storage
    B->>A: Verify session or make a protected request with Bearer token
    A->>A: Verify HS256 signature, expiry and subject
    A->>D: Look up current account and role
    A-->>B: Return result or reject unauthorized access
```

Signup normalizes email, hashes passwords with bcrypt cost 12 and lets the database assign the fan role. The browser blocks overlapping auth submissions, times out a stalled request after 30 seconds and displays errors inline. Protected routes check the account and its current database role. Prediction submission requires a fan, and manual simulation requires an admin. Chat and Ask require a signed-in account. Public score, chat history and WebSocket subscriptions support guest viewing. Logout clears the local browser session. [Auth routes](backend/src/routes/auth.routes.js) · [Auth middleware](backend/src/middleware/auth.middleware.js) · [Browser session](frontend/src/auth/AuthContext.jsx)

## Live delivery and WebSocket replay

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as Express API
    participant W as WebSocket server
    participant D as PostgreSQL

    B->>A: GET match snapshot
    A->>D: Read scorecard, cursor and deliveries in one snapshot
    A-->>B: Snapshot with lastSeq
    B->>W: Connect with matchId and last applied sequence
    W->>W: Register subscriber and start buffering live events
    W->>D: Read the latest committed sequence as the cutoff
    loop Pages up to the cutoff
        W->>D: Read balls after the cursor in sequence order
        W-->>B: Replay ordered balls
    end
    W-->>B: Flush buffered balls in order and skip duplicates
    W-->>B: Continue with live balls and related updates
    B->>B: Apply contiguous sequences and advance the cursor
```

The simulator normally attempts a delivery every three seconds. Its script contains 26 deliveries across two innings. The timer and admin endpoint share the same queue and transaction path. Each commit inserts the delivery and advances the match cursor before the process emits a ball event. The score includes batter runs and extras, while overs and run rate use legal balls. [Simulator](backend/src/services/simulator.service.js) · [Ball writer](backend/src/services/ball.service.js) · [Scorecard](backend/src/services/scorecard.service.js)

The server subscribes before reading the high-water mark. It replays pages of 250 balls through that fixed cutoff, then drains the sorted live buffer without yielding between the handoff steps. The client ignores sequences it has already applied. If a gap persists, it reconnects from the last contiguous sequence with backoff. Only ball events advance this cursor. Commentary and chat use delivery sequence and message ID respectively for matching records, and the client reloads saved commentary, chat, predictions and rankings through REST after reconnecting. [WebSocket server](backend/src/websocket.js) · [Browser WebSocket](frontend/src/lib/liveSocket.js) · [Live match hook](frontend/src/hooks/useLiveMatch.js)

## Prediction locking and settlement

```mermaid
flowchart TD
    Pick[Fan submits an over prediction] --> PickLock[Lock the match row]
    PickLock --> Started{Any delivery in the target over?}
    Started -->|Yes| Conflict[Return HTTP 409]
    Started -->|No| Insert[Insert one prediction per fan and over]

    Delivery[Timer or admin requests a delivery] --> BallLock[Lock the same match row]
    BallLock --> Ball[Insert ball and update match cursor]
    Ball --> Last{Sixth legal delivery of the over?}
    Last -->|Yes| Settle[Sum batter runs and extras and settle pending predictions]
    Last -->|No| Commit[Commit delivery transaction]
    Settle --> Commit
    Commit --> Publish[Broadcast ball and refresh rankings when needed]
```

The PostgreSQL row lock decides the order between the pick and the first delivery. A wide or no-ball can close predictions even though it does not count toward the six legal deliveries. The settlement update runs inside the delivery transaction and updates only pending predictions. Picks use `0–5`, `6–10` or `11+` runs and award 10 points for an exact pick, 3 for an adjacent pick and 0 otherwise. The leaderboard reads settled predictions and sorts by total points, exact picks and user ID. The cycle leaderboard starts fresh on rollover, and the all-time view aggregates historical cycles. [Prediction service](backend/src/services/prediction.service.js) · [Scoring rules](backend/src/services/prediction-scoring.js) · [Leaderboard](backend/src/services/leaderboard.service.js)

## AI integration and caching

| Feature | Input and validation | Persistence and failure behavior |
| --- | --- | --- |
| Chat moderation | The signed-in chat route allows five attempts per ten seconds per account. Gemini returns a constrained classification, which the server checks before accepting the message. | Accepted messages are stored and then broadcast. Rejections return HTTP 422. Provider failure returns HTTP 503 and leaves the message unpublished. |
| Delivery commentary | The worker consumes committed balls. It sends structured delivery facts and accepts a short line only when it matches the delivery. | It saves commentary by match and sequence if the field is still empty, then publishes an update. Non-quota generation failures can produce a labeled deterministic fallback. |
| Ask the Match | The signed-in route allows five requests per minute per account. PostgreSQL supplies facts from a read-only repeatable-read transaction, and Gemini selects from allowed fact keys. Fan names are excluded from the provider's leaderboard context. | Express formats the visible answer from server-calculated facts. Unrelated questions receive a refusal. Provider failure returns HTTP 503. The model has no direct database or SQL access. |

The 128-entry in-memory LRU stores validated commentary keyed by the delivery facts sent to Gemini. Cycle and delivery IDs stay out of the key, so the same scripted delivery can reuse a line across cycles. Concurrent misses for the same facts share one request. Saved commentary persists in PostgreSQL, and the worker checks up to 12 recent unfinished deliveries on startup. [Commentary worker](backend/src/services/commentary.service.js) · [Fan routes](backend/src/routes/fan.routes.js) · [Ask service](backend/src/services/ask-match.service.js)

## Concurrency and backpressure

| Path | Current controls |
| --- | --- |
| Simulator and predictions | At most 16 outstanding simulation jobs in one process. Delivery writes and prediction submissions use `SELECT ... FOR UPDATE` on the match row. Snapshot and Ask reads use read-only repeatable read. |
| WebSockets | Up to 1,000 pending balls and 100 other updates per replaying connection, plus the latest pending leaderboard. A socket above the 1 MiB outgoing buffer cap is terminated so it can resume from a cursor. Heartbeats run every 30 seconds. Leaderboard refreshes are coalesced per match. |
| Commentary | Two active jobs and 24 pending deliveries. Quota exhaustion schedules a later wake-up, while cache hits can still be served. When the queue fills, new arrivals can displace its oldest pending delivery. Scoring and broadcast continue independently. |
| Gemini | Eight aggregate in-flight requests. The provider client reserves two slots for interactive traffic and approximately one quarter of its configurable minute and daily budgets. Moderation and commentary each have a 10-second provider deadline. Ask has a 22-second deadline. |

These controls operate inside one process, except for PostgreSQL transactions and locks. Provider quota cooldowns and chat and Ask counters are stored in memory. [Transactions](backend/src/services/match-transaction.js) · [Gemini client](backend/src/services/ai.service.js) · [Request limiter](backend/src/middleware/rate-limit.middleware.js)

## Deployment and current limitations

The deployed topology is one Render web service connected to Supabase and Gemini. The root build command is `npm run install:all && npm run build`, and the start command is `npm start`. Express listens on the host-supplied `PORT` and exposes `/api/health` as the process health endpoint. Startup checks the required tables and a live demo row before starting the timer. Database access, signing configuration and Gemini access are supplied through server-side environment variables. Shutdown stops the timer and closes WebSockets and the database pool. A sleeping or stopped service pauses the simulator. [Deployment setup](README.md#deployment) · [Backend startup](backend/src/server.js)

- The script serves one demo match. A single process owns the timer, subscriptions, queue and cache. Restarts clear the volatile state, while saved balls, predictions, chat and commentary remain available from PostgreSQL.
- Commit and event publication are separate actions. A process failure between them can suppress a live event, and a reconnect can recover the committed delivery from PostgreSQL. Historical rows accumulate as cycles repeat. Current-cycle and all-time rankings are computed from stored predictions on demand.
- Current sessions use browser-stored JWTs. Logout removes the browser's copy. The application has no server-side session revocation or token refresh endpoint.
- Gemini capacity can delay or leave gaps in commentary and temporarily affect chat or Ask. The score path can run without a Gemini key. A local regression verifies broadcast to 50 simultaneous sockets. Production capacity for 100,000 users has not been measured. [Backend fan-out test](backend/test/backend.test.js)

## Scaling strategy for 100,000 users

**Proposed design.** Treat 100,000 simultaneous viewers as a planning target. At the current one-ball-per-three-seconds cadence, a single popular match would send about 33,000 ball frames per second before commentary, chat, rankings, reconnect traffic and protocol overhead. Size and test the fan-out path separately from match writes.

1. **Keep one authoritative writer per match.** Move the timer and admin commands behind a worker with explicit ownership of each match. Keep PostgreSQL sequence assignment and over closure atomic. Store an outbox event in the same transaction as each committed change so an interrupted publisher can resume. Partition the durable stream by match ID and deduplicate ball events by match and sequence. Shard distinct matches across writers while keeping any one match ordered.
2. **Scale fan-out independently.** Serve static assets from a CDN and put multiple WebSocket gateways behind a load balancer. Subscribe each gateway to the stream for its connected matches. Cache public snapshots and recent replay ranges so a reconnect wave does not turn into one database query per connection. Keep cursor-based replay and per-connection backpressure. Use randomized client backoff and a fresh snapshot when a cursor falls outside retained online history.
3. **Protect transactional prediction semantics.** Move admission coordination from a match-wide lock to an authoritative per-over record if lock contention warrants it. The first delivery must atomically close that over to picks. Record each finished over's actual runs and bucket before dispatching idempotent settlement jobs. Batch pending rows and update leaderboard projections by cycle, exposing pending settlement while those projections catch up. Cache paginated ranking views and coalesce updates for viewers.
4. **Share limits and caches across instances.** Put per-account rate limits and Gemini budget accounting in a shared store. Keep commentary lower priority than moderation and Ask. Cache commentary across workers using versioned model, prompt and fact keys. Bound and pace chat traffic and publish only accepted messages. Use pooled database connections, monitor query cost and archive old completed cycles according to an explicit retention policy.
5. **Measure before increasing traffic.** Load-test a hot match with 100,000 sockets, a reconnect storm, prediction bursts just before an over starts, and a provider outage. Measure event latency, connection churn, replay throughput, slow-client disconnects, database lock waits, settlement lag and moderation latency. Roll out incrementally against those measurements.
