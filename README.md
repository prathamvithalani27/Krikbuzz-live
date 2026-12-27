# Krikbuzz Live

**[Live Demo](https://krikbuzz-live-et7j.onrender.com/)**

Krikbuzz Live is a cricket match centre with a live scorecard, fan predictions, rankings, moderated chat and match Q&A. It plays an **original scripted cricket match** that loops continuously while the backend is running. PostgreSQL stores each delivery and the demo's progress.

Guests can follow the score, read commentary and chat, and view rankings. Signed-in fans can predict over totals, post messages, and ask about current match facts. Admins can advance the demo by one delivery.

## Stack and architecture

- **Browser** uses React, Vite, Tailwind CSS, React Router and Lucide. It uses Fetch for REST and the browser WebSocket API for live updates.
- **Server** uses Node.js 24, Express, node-postgres, bcrypt, JWT and ws. One process serves the production SPA, REST API and WebSocket endpoint.
- **External services** are Supabase PostgreSQL over verified TLS and Google Gemini for structured AI responses.

```mermaid
flowchart LR
    Browser[React client] <-->|REST and WebSocket| Express[Express and ws]
    Timer[Three-second timer] --> Writer[Ball transaction]
    Express -->|Admin simulation| Writer
    Writer -->|Row lock and commit| Postgres[(Supabase PostgreSQL)]
    Writer -->|Committed delivery| Express
    Express -->|Verified TLS reads and writes| Postgres
    Express --> Gemini[Google Gemini]
```

The browser starts from one consistent, bounded match snapshot and opens the socket from its delivery cursor. Missed balls replay in order on reconnect. Commentary arrives separately and updates the existing ball. The timer and admin endpoint share one simulation queue. Match cycles repeat while the delivery sequence keeps increasing.

## Database

| Table | Stored data |
| --- | --- |
| `users` | Display name, unique email, bcrypt hash, and fan or admin role |
| `matches` | Teams, status, active cycle, and last committed sequence |
| `balls` | Deliveries and saved commentary, unique by match and sequence |
| `predictions` | Picks and settlements, unique by fan, match, cycle, innings and over |
| `chat_messages` | Moderation-approved match messages and their authors |

Balls, predictions, and chat reference matches. Predictions and chat also reference users. All five tables enable RLS and deny direct access to public client roles. Express connects as the server-side database role and enforces application authorization.

**Fresh Supabase project.** In the target project's SQL Editor, run these files in order.

1. [Base schema](supabase/migrations/20261227090000_create_base_schema.sql)
2. [Predictions](supabase/migrations/20261227093756_create_predictions.sql)
3. [Chat](supabase/migrations/20261227104643_create_chat_messages.sql)
4. [Demo seed](supabase/seed.sql)

The seed inserts a live demo only if absent. Repeating it preserves the current cycle and sequence. Use the table owner or a server role with equivalent RLS access for the backend connection.

**Existing Supabase project.** Confirm the five tables and live demo row already exist. The hosted project used in the audit already has them. The baseline is for fresh databases. Apply only a migration confirmed to be missing after inspecting the target. Public signup creates fans. An evaluator who needs admin controls should use an existing authorized admin account.

## Local setup

Install Node.js 24 and npm. Copy [backend/.env.example](backend/.env.example) to `backend/.env` if that file is absent. Put the values in the ignored local copy or in the hosting environment.

| Variable | Setting |
| --- | --- |
| `DATABASE_URL` | Supabase PostgreSQL URI used by the server |
| `JWT_SECRET` | A strong, randomly generated signing secret |
| `GEMINI_API_KEY` | Optional for the core match and required for live AI requests |
| `PORT` | Optional server port, defaults to `5000` |
| `GEMINI_TEXT_MODEL`, `GEMINI_MODERATION_MODEL` | Optional model IDs, default `gemini-3.5-flash-lite` |
| `GEMINI_REQUESTS_PER_MINUTE`, `GEMINI_REQUESTS_PER_DAY` | Optional shared request caps, default `10` and `200` |

From the repository root on Windows, install both lockfiles and run the production build.

```powershell
npm.cmd run install:all
npm.cmd run build
npm.cmd start
```

Open [the match centre](http://127.0.0.1:5000/), [sign up](http://127.0.0.1:5000/signup), or open the [admin dashboard](http://127.0.0.1:5000/admin). Express serves `frontend/dist`. Startup verifies the database tables and live demo before starting the timer.

For frontend development, keep the backend running and use `npm.cmd --prefix frontend run dev` from the root. Open [Vite on port 5173](http://127.0.0.1:5173). Its HTTP and WebSocket proxy targets the backend on port 5000 by default. Set `BACKEND_ORIGIN` in the frontend terminal to change the proxy target. Connections in the production browser are same-origin.

## HTTP API

Protected requests use `Authorization: Bearer <token>`. Successful responses and API errors use JSON.

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | Process health |
| `POST /api/auth/signup` | Public | Create a fan from `name`, `email` and `password` |
| `POST /api/auth/login` | Public | Sign in with `email` and `password` |
| `GET /api/auth/me` | Signed in | Verify token and current role |
| `GET /api/matches` | Public | List matches |
| `GET /api/matches/:id/scorecard` | Public | Active-cycle innings totals |
| `GET /api/matches/:id/snapshot` | Public | Consistent scorecard, cursor, started overs, and at most 60 current-cycle balls |
| `GET /api/matches/:id/balls?since=0&limit=250` | Public | Read a sequence page. Follow `nextSince` until it is null. Limit is 1–500 |
| `GET /api/matches/:id/predictions` | Signed in | Caller’s predictions for the current cycle |
| `POST /api/matches/:id/predictions` | Fan | Submit `innings`, zero-based `over`, `bucket`, and optional `cycleId` |
| `GET /api/matches/:id/leaderboard?scope=cycle` | Public | Show cycle ranking. Use `scope=all` for all time |
| `GET /api/matches/:id/chat?limit=50` | Public | Read recent chat. Use `before=nextBefore` for older history |
| `POST /api/matches/:id/chat` | Signed in | Submit moderated `text` of up to 500 characters |
| `POST /api/matches/:id/ask` | Signed in | Submit a `question` of up to 300 characters and receive an `answer` |
| `POST /api/matches/:id/simulate` | Admin | Insert the next scripted demo delivery |

Signup, chat, prediction, and simulation return `201` on success. Auth errors use `401` or `403`. A duplicate, started-over, or stale-cycle prediction receives `409`. Moderation rejection receives `422`. Chat allows five attempts in ten seconds and Ask allows five per minute per account. Rate-limit responses include `Retry-After`.

## WebSocket API

Connect to `/ws?matchId=demo&since=LAST_APPLIED_SEQ`. An HTTPS page uses `wss:`.

| Event | Payload and client action |
| --- | --- |
| `ball` | Stored delivery including `match_id`, `cycle_id` and `seq`. Apply in order and advance the ball cursor |
| `commentary` | `matchId`, `seq` and `commentary`. Update that delivery |
| `leaderboard` | `matchId`, `cycleId` and `leaderboard`. Apply rankings for the relevant cycle |
| `chat` | `matchId` and `message`. Merge by message ID |

On reconnect, the client refreshes saved commentary, chat history, predictions and leaderboard data through REST. Only ball events advance the replay cursor.

## Scoring, predictions and AI

Runs include batter runs and extras. Legal deliveries determine overs and run rate. Illegal deliveries can score runs and lock an over. The script has two innings with two overs each. The UI labels overs starting at one, while the API uses zero-based over numbers.

| Pick compared with actual bucket | Points |
| --- | --- |
| Exact | 10 |
| Adjacent | 3 |
| Incorrect and non-adjacent | 0 |

The buckets are `0-5`, `6-10` and `11+`. A shared match-row lock decides whether a prediction arrives before the first delivery of its over. The sixth legal delivery settles the over in the same transaction. Ranking sorts by points, exact picks, then user ID.

Gemini classifies chat through a constrained schema. The server persists and broadcasts accepted messages only after validation. Keep sensitive information out of chat, since the provider receives message text. Commentary runs after the ball commits and broadcasts. It validates a generated line against delivery facts, caches successful lines in a 128-entry in-memory cache, and saves the result by sequence. Deterministic fallback lines are labeled.

Ask reads a consistent snapshot, asks Gemini to select allowed fact keys, and formats the answer using values already calculated from PostgreSQL. The provider has no SQL or external tool access. Ask gives Gemini up to 22 seconds and returns a temporary-unavailable response if the provider fails. Moderation and commentary retain their 10-second per-request deadlines. The shared provider concurrency and rate limits apply to all three features.

## Testing

```powershell
npm.cmd run test:backend
npm.cmd run test:frontend
npm.cmd run build
```

Backend tests apply production migrations to PGlite and mock Gemini. Playwright exercises the browser with mocked APIs and WebSocket traffic. It uses installed Edge on Windows when available. On other systems install Chromium with `npx playwright install chromium` from `frontend`, or set `PLAYWRIGHT_CHANNEL` for an installed browser.

The latest regression run passed 48 backend tests and 11 Playwright tests, and the Vite production build succeeded. In the production browser connected to Supabase and Gemini, Ask returned the exact PostgreSQL wicket count and refused an unrelated question. During a Gemini HTTP 503, the browser displayed the temporary-unavailable message.

The live admin walkthrough passed against Supabase. The dedicated admin signed in, triggered delivery #106, and saw it on the admin dashboard. Two independent fan dashboards received identical WebSocket messages and rendered the same delivery.

## Deployment

Deploy from the repository root as **one Node.js 24 web service**. Set the server environment variables above and let the host supply `PORT`. Use `/api/health` for the health check and allow WebSocket upgrades on the HTTPS endpoint.

```sh
# Build command
npm run install:all && npm run build

# Start command
npm start
```

[Render Web Services](https://render.com/docs/websocket) supports WebSockets over HTTPS. [Render Free](https://render.com/docs/free) sleeps after 15 minutes without inbound traffic and has a monthly free-hours cap. A sleeping process pauses the simulator. This works for an attended evaluation. An unattended continuous demo needs an always-on process.

[Railway](https://docs.railway.com/guides/public-networking) is another option for Node and WebSocket traffic. Its [Free plan](https://docs.railway.com/pricing/free-plan) is resource-limited and sleeps based on outbound inactivity. The simulator's database requests can keep it active and consume the included allowance. Use one instance and choose an always-on service if continuity is required.

## Limitations

- The feed is the looping demo. Custom match management and official match feeds are outside its scope.
- WebSocket fan-out, quotas and caches live in one process. Rate counters and commentary cache reset on process restart.
- Gemini limits can temporarily affect chat and Ask. Scores, predictions and leaderboards continue.
- Predictions are shown for the current cycle. Chat retains its complete history in PostgreSQL and keeps up to 300 loaded messages in the browser.

## Evaluator walkthrough

1. Open the match centre as a guest. Watch the score, recent deliveries and a commentary update.
2. Sign up as a fan. Choose a future over and submit a bucket. Watch it lock, settle, and update the leaderboard.
3. Send a cricket-related chat message. Ask for the current score or run rate and compare it with the scorecard.
4. Open a second browser context. Disconnect and reconnect it, then compare scores and recent sequences.
5. Sign in with an authorized admin account. Open `/admin`, simulate one ball, and verify that the guest tab receives it.
