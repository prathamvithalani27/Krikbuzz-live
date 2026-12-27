import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { readFile } from "node:fs/promises";
import { after, before, mock, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import jwt from "jsonwebtoken";
import pg from "pg";
import { WebSocket } from "ws";
import { createHttpServer } from "../src/app.js";
import pool, { verifiedConnectionString } from "../src/config/db.js";
import { demoDeliveries } from "../src/data/demo.deliveries.js";
import { recordBall } from "../src/services/ball.service.js";
import { simulateNextBall, startSimulator } from "../src/services/simulator.service.js";
import { installTestSchema } from "../test-support/database.js";

const db = new PGlite();
const previousJwtSecret = process.env.JWT_SECRET;
const clients = new Set();
let server;
let baseUrl;

before(async () => {
    // Use a fresh embedded PostgreSQL database. The application pool never connects.
    mock.method(pool, "query", (sql, params) => db.query(sql, params));
    mock.method(pool, "connect", async () => ({
        query: (sql, params) => db.query(sql, params),
        release() {}
    }));
    process.env.JWT_SECRET = "krikbuzz-integration-test-secret";

    await installTestSchema(db);
    await db.exec(`
        INSERT INTO matches (id, title, team_a, team_b, cycle_id, last_seq) VALUES
            ('demo', 'Demo match', 'Team A', 'Team B', 1, 0),
            ('score', 'Score test', 'Team C', 'Team D', 2, 14),
            ('empty', 'Empty match', 'Team E', 'Team F', 1, 0),
            ('archive', 'Replay test', 'Team G', 'Team H', 20, 501);

        INSERT INTO balls (match_id, cycle_id, seq, runs_batter, is_wicket)
        SELECT 'score', 2, seq, 1, seq = 11 FROM generate_series(2, 11) AS seq;

        INSERT INTO balls
            (match_id, cycle_id, seq, innings, runs_batter, runs_extras, extra_type, is_legal)
        VALUES
            ('score', 1, 1, 1, 99, 0, NULL, true),
            ('score', 2, 12, 1, 0, 1, 'wide', false),
            ('score', 2, 13, 1, 2, 2, 'no-ball', false),
            ('score', 2, 14, 2, 0, 1, 'wide', false);

        INSERT INTO balls (match_id, cycle_id, seq)
        SELECT 'archive', 1 + (seq - 1) / 26, seq FROM generate_series(1, 501) AS seq;
    `);

    await listen();
});

after(async () => {
    await closeServer();
    mock.restoreAll();
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;
    await db.close();
});

async function listen() {
    server = createHttpServer({ ai: { enabled: false } });
    const listening = once(server, "listening");
    server.listen(0, "127.0.0.1");
    await listening;
    baseUrl = `http://127.0.0.1:${server.address().port}`;
}

async function closeServer() {
    if (!server?.listening) return;

    await Promise.all(Array.from(clients, terminateClient));
    await new Promise(resolve => server.close(resolve));
}

test("production migrations recreate five protected tables and demo seed stays repeatable", async () => {
    const { rows } = await db.query(`
        SELECT relname, relrowsecurity, has_table_privilege('anon', oid, 'SELECT') AS exposed
        FROM pg_class WHERE oid IN ('users'::regclass, 'matches'::regclass, 'balls'::regclass,
            'predictions'::regclass, 'chat_messages'::regclass)
    `);
    assert.equal(rows.length, 5);
    assert.ok(rows.every(row => row.relrowsecurity && !row.exposed));
    const seed = await readFile(new URL("../../supabase/seed.sql", import.meta.url), "utf8");
    await db.exec("BEGIN");
    try {
        // This is an isolated, rolled-back test. Verify both initial creation and repeat safety.
        await db.exec("DELETE FROM matches WHERE id = 'demo'");
        await db.exec(seed);
        assert.deepEqual((await db.query("SELECT status, cycle_id, last_seq FROM matches WHERE id = 'demo'")).rows[0],
            { status: "live", cycle_id: 1, last_seq: 0 });
        await db.exec("UPDATE matches SET cycle_id = 3, last_seq = 52 WHERE id = 'demo'");
        await db.exec(seed);
        assert.deepEqual((await db.query("SELECT cycle_id, last_seq FROM matches WHERE id = 'demo'")).rows[0],
            { cycle_id: 3, last_seq: 52 });
    } finally {
        await db.exec("ROLLBACK");
    }
});

test("verified TLS options survive URI parameters and checked-out client errors are handled", t => {
    const connectionString = verifiedConnectionString("postgres://example:placeholder@localhost:5432/demo?sslmode=disable&ssl=0&application_name=audit");
    const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: true } });
    assert.equal(client.connectionParameters.ssl.rejectUnauthorized, true);
    assert.equal(client.connectionParameters.application_name, "audit");

    const log = t.mock.method(console, "error", () => {});
    const checkedOut = new EventEmitter();
    pool.emit("connect", checkedOut);
    assert.doesNotThrow(() => checkedOut.emit("error", Object.assign(new Error("network reset"), { code: "ECONNRESET" })));
    assert.deepEqual(log.mock.calls[0].arguments, ["Database connection error", "ECONNRESET"]);
});

function openClient(matchId, since) {
    const url = new URL("/ws", baseUrl);
    url.protocol = "ws:";
    url.search = new URLSearchParams({ matchId, since });
    const socket = new WebSocket(url);
    const messages = [];
    clients.add(socket);

    socket.on("error", () => {});
    socket.on("message", data => {
        const message = JSON.parse(data);
        if (message.type !== "leaderboard") messages.push(message);
    });
    socket.once("close", () => clients.delete(socket));

    return { socket, messages };
}

async function terminateClient(socket) {
    if (socket.readyState === WebSocket.CLOSED) return;

    const closed = new Promise(resolve => socket.once("close", resolve));
    socket.terminate();
    await closed;
}

async function waitForMessages(client, count) {
    const signal = AbortSignal.timeout(5_000);
    while (client.messages.length < count) {
        await once(client.socket, "message", { signal });
    }
}

function post(path, body, token) {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = `Bearer ${token}`;

    return fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body)
    });
}

test("health, signup, login, me, and admin authorization work through HTTP", async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    assert.deepEqual(await health.json(), { status: "ok" });

    const credentials = { email: " Player@Example.test ", password: "test-password" };
    const signup = await post("/api/auth/signup", { name: "Test Player", role: "admin", ...credentials });
    assert.equal(signup.status, 201);
    const { token, user } = await signup.json();
    assert.equal(user.email, "player@example.test");
    assert.equal(user.password_hash, undefined);

    const me = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(me.status, 200);
    assert.deepEqual(await me.json(), { user: { id: user.id, role: "fan" } });

    const login = await post("/api/auth/login", credentials);
    assert.equal(login.status, 200);
    assert.deepEqual((await login.json()).user, user);

    const badLogin = await post("/api/auth/login", { ...credentials, password: "wrong-password" });
    assert.equal(badLogin.status, 401);
    assert.equal((await post("/api/matches/demo/simulate")).status, 401);
    assert.equal((await post("/api/matches/demo/simulate", undefined, token)).status, 403);
});

test("expired or non-integer JWT identities and malformed API requests return JSON errors", async () => {
    for (const [sub, expiresIn] of [["1", -1], ["non-numeric", "1h"], ["2147483648", "1h"]]) {
        const token = jwt.sign({ sub }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn });
        const me = await fetch(`${baseUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
        assert.equal(me.status, 401);
    }
    const notFound = await fetch(`${baseUrl}/API/missing`, { headers: { Accept: "text/html" } });
    assert.equal(notFound.status, 404);
    assert.deepEqual(await notFound.json(), { message: "API route not found" });
    const syntax = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{"
    });
    assert.equal(syntax.status, 400);
    assert.deepEqual(await syntax.json(), { message: "Invalid request" });
});

test("HTTP delivery history is paged by sequence with a bounded limit", async () => {
    const first = await (await fetch(`${baseUrl}/api/matches/archive/balls?since=0`)).json();
    assert.equal(first.balls.length, 250);
    assert.equal(first.nextSince, 250);
    const last = await (await fetch(`${baseUrl}/api/matches/archive/balls?since=${first.nextSince}&limit=500`)).json();
    assert.equal(last.balls[0].seq, 251);
    assert.equal(last.balls.at(-1).seq, 501);
    assert.equal(last.nextSince, null);
    assert.equal((await fetch(`${baseUrl}/api/matches/archive/balls?limit=501`)).status, 400);
});

test("graceful shutdown closes active websocket clients with a going-away code", async () => {
    const app = createHttpServer({ ai: { enabled: false } });
    const listening = once(app, "listening");
    app.listen(0, "127.0.0.1");
    await listening;
    const socket = new WebSocket(`ws://127.0.0.1:${app.address().port}/ws?matchId=demo&since=0`);
    await once(socket, "open");
    const closed = once(socket, "close");
    await app.shutdown();
    assert.equal((await closed)[0], 1001);
});

test("scorecard uses the current cycle and counts legal balls, runs, and wickets per innings", async () => {
    const matches = await fetch(`${baseUrl}/api/matches`);
    assert.ok((await matches.json()).matches.some(match => match.id === "demo"));

    const response = await fetch(`${baseUrl}/api/matches/score/scorecard`);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).scorecard, {
        matchId: "score",
        title: "Score test",
        teamA: "Team C",
        teamB: "Team D",
        status: "live",
        cycleId: 2,
        innings: [
            { innings: 1, runs: 15, extras: 3, wickets: 1, legalBalls: 10, overs: "1.4", runRate: 9 },
            { innings: 2, runs: 1, extras: 1, wickets: 0, legalBalls: 0, overs: "0.0", runRate: 0 }
        ]
    });

    const empty = await fetch(`${baseUrl}/api/matches/empty/scorecard`);
    assert.equal(empty.status, 200);
    assert.deepEqual((await empty.json()).scorecard.innings, []);
    const missing = await fetch(`${baseUrl}/api/matches/missing/scorecard`);
    assert.equal(missing.status, 404);
});

test("invalid subscriptions close and long history replays across pages in sequence order", async t => {
    for (const [matchId, since] of [["", 0], ["demo", "1.5"], ["missing", 0]]) {
        const { socket } = openClient(matchId, since);
        t.after(() => terminateClient(socket));
        const [code] = await once(socket, "close", { signal: AbortSignal.timeout(5_000) });
        assert.equal(code, 1008);
    }

    const archive = openClient("archive", 0);
    t.after(() => terminateClient(archive.socket));
    await waitForMessages(archive, 501);
    assert.deepEqual(archive.messages.map(ball => ball.seq), Array.from({ length: 501 }, (_, i) => i + 1));
    assert.ok(archive.messages.every(ball => ball.type === "ball" && ball.match_id === "archive"));
});

test("match snapshots share cycle and cursor, retain totals, and bound recent deliveries", async () => {
    const archived = await fetch(`${baseUrl}/api/matches/archive/snapshot`);
    const archive = await archived.json();
    assert.equal(archived.status, 200);
    assert.equal(archive.scorecard.cycleId, 20);
    assert.equal(archive.lastSeq, 501);
    assert.deepEqual(archive.balls.map(ball => ball.seq), [495, 496, 497, 498, 499, 500, 501]);

    await db.exec(`
        INSERT INTO matches (id, title, team_a, team_b, cycle_id, last_seq)
        VALUES ('long', 'Long innings', 'Team A', 'Team B', 1, 75);
        INSERT INTO balls (match_id, cycle_id, seq, over_number, runs_batter)
        SELECT 'long', 1, seq, (seq - 1) / 6, 1 FROM generate_series(1, 75) AS seq;
    `);
    const snapshot = await (await fetch(`${baseUrl}/api/matches/long/snapshot`)).json();
    assert.equal(snapshot.scorecard.innings[0].runs, 75);
    assert.equal(snapshot.balls.length, 60);
    assert.equal(snapshot.balls[0].seq, 16);
    assert.equal(snapshot.balls.at(-1).seq, 75);
    assert.ok(snapshot.startedOvers.includes("1:0"));
    assert.equal((await fetch(`${baseUrl}/api/matches/missing/snapshot`)).status, 404);
});

test("admin commits during replay arrive once, in order, and across cycles and server restarts", { timeout: 20_000 }, async t => {
    const adminSignup = await post("/api/auth/signup", {
        name: "Test Admin", email: "admin@example.test", password: "test-password"
    });
    assert.equal(adminSignup.status, 201);
    const { token, user } = await adminSignup.json();
    await db.query("UPDATE users SET role = 'admin' WHERE id = $1", [user.id]);

    for (let i = 0; i < 25; i++) await simulateNextBall();

    const cutoffStarted = Promise.withResolvers();
    const readCutoff = Promise.withResolvers();
    const historyRead = Promise.withResolvers();
    const finishReplay = Promise.withResolvers();
    const query = pool.query;
    const pauseReplay = t.mock.method(pool, "query", async (sql, params) => {
        if (sql.startsWith("SELECT last_seq") && params[0] === "demo") {
            cutoffStarted.resolve();
            await readCutoff.promise;
        }

        const result = await query(sql, params);
        if (params?.[0] === "demo" && params[1] === 24 && params[2] === 26) {
            historyRead.resolve();
            await finishReplay.promise;
        }
        return result;
    });

    const reconnecting = openClient("demo", 24);
    t.after(() => terminateClient(reconnecting.socket));

    try {
        // Ball 26 appears in both the live buffer and the historical query.
        await cutoffStarted.promise;
        const response = await post("/api/matches/demo/simulate", undefined, token);
        assert.equal(response.status, 201);
        assert.equal((await response.json()).ball.seq, 26);
        readCutoff.resolve();

        // These commits happen after the historical query took its snapshot.
        await historyRead.promise;
        assert.equal((await simulateNextBall()).seq, 27);
        assert.equal((await simulateNextBall()).seq, 28);
    } finally {
        pauseReplay.mock.restore();
        readCutoff.resolve();
        finishReplay.resolve();
    }

    await waitForMessages(reconnecting, 4);
    const next = await simulateNextBall();
    await waitForMessages(reconnecting, 5);
    assert.deepEqual(reconnecting.messages.map(ball => [ball.seq, ball.cycle_id]), [
        [25, 1], [26, 1], [27, 2], [28, 2], [29, 2]
    ]);
    assert.equal(next.seq, 29);

    const score = await fetch(`${baseUrl}/api/matches/demo/scorecard`);
    const { scorecard } = await score.json();
    assert.equal(scorecard.cycleId, 2);
    assert.deepEqual(scorecard.innings, [
        { innings: 1, runs: 5, extras: 1, wickets: 0, legalBalls: 2, overs: "0.2", runRate: 15 }
    ]);

    await closeServer();
    await listen();

    const restarted = openClient("demo", 26);
    t.after(() => terminateClient(restarted.socket));
    await waitForMessages(restarted, 3);
    assert.deepEqual(restarted.messages.map(ball => ball.seq), [27, 28, 29]);

    const history = await fetch(`${baseUrl}/api/matches/demo/balls?since=26`);
    assert.deepEqual((await history.json()).balls.map(ball => ball.seq), [27, 28, 29]);
});

test("a failed COMMIT rolls back match progress and emits no ball", async t => {
    const { rows: [match] } = await db.query("SELECT last_seq FROM matches WHERE id = 'demo'");
    const client = openClient("demo", match.last_seq);
    t.after(() => terminateClient(client.socket));
    await once(client.socket, "open");

    await assert.rejects(recordBall("demo", {
        ...demoDeliveries[0],
        is_wicket: true,
        wicket_type: "invalid-test-wicket"
    }), { code: "23503" });
    const ball = await simulateNextBall();
    await waitForMessages(client, 1);

    assert.equal(ball.seq, match.last_seq + 1);
    assert.equal(client.messages.length, 1);
    assert.equal(client.messages[0].seq, ball.seq);
    assert.equal(client.messages[0].id, ball.id);
});

test("50 simultaneous subscribers receive identical automatic sequences within one second of commit", { timeout: 15_000 }, async t => {
    const { rows: [match] } = await db.query("SELECT last_seq FROM matches WHERE id = 'demo'");
    const spectators = Array.from({ length: 50 }, () => openClient("demo", match.last_seq));
    const otherMatch = openClient("empty", 0);
    const connections = [...spectators, otherMatch];
    t.after(() => Promise.all(connections.map(client => terminateClient(client.socket))));
    await Promise.all(connections.map(({ socket }) => once(socket, "open")));

    const committedAt = [];
    t.mock.method(pool, "connect", async () => ({
        async query(sql, params) {
            const result = await db.query(sql, params);
            if (sql === "COMMIT") committedAt.push(performance.now());
            return result;
        },
        release() {}
    }));

    const timer = startSimulator();
    t.after(() => clearInterval(timer));
    for (let count = 1; count <= 2; count++) {
        await Promise.all(spectators.map(client => waitForMessages(client, count)));
        const fanoutMs = performance.now() - committedAt[count - 1];
        assert.ok(fanoutMs < 1_000);
        t.diagnostic(`Delivery ${count} reached all 50 subscribers ${fanoutMs.toFixed(1)} ms after commit`);
    }
    const expected = spectators[0].messages;
    assert.deepEqual(expected.map(ball => ball.seq), [match.last_seq + 1, match.last_seq + 2]);
    assert.ok(expected.every(ball => ball.type === "ball"));
    for (const { messages } of spectators) assert.deepEqual(messages, expected);
    t.diagnostic(`Automatic delivery interval: ${Math.round(committedAt[1] - committedAt[0])} ms`);
    assert.deepEqual(otherMatch.messages, []);
});
