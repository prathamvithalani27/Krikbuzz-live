import assert from "node:assert/strict";
import { once } from "node:events";
import { after, before, mock, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import jwt from "jsonwebtoken";
import { WebSocket } from "ws";
import { createHttpServer } from "../src/app.js";
import pool from "../src/config/db.js";
import { demoDeliveries } from "../src/data/demo.deliveries.js";
import { recordBall } from "../src/services/ball.service.js";
import { withLockedMatch } from "../src/services/match-transaction.js";
import { bucketForRuns, predictionBuckets, scorePrediction } from "../src/services/prediction-scoring.js";
import { settleOver } from "../src/services/prediction.service.js";
import { simulateNextBall } from "../src/services/simulator.service.js";
import { installTestSchema } from "../test-support/database.js";

const db = new PGlite();
const previousJwtSecret = process.env.JWT_SECRET;
const users = {};
let server;
let baseUrl;
let transactionQueue = Promise.resolve();

const firstOver = { innings: 1, over: 0 };
const firstBall = demoDeliveries[0];
const wide = { ...firstBall, runs_batter: 0, runs_extras: 1, extra_type: "wide", is_legal: false };
const noBall = { ...wide, runs_batter: 2, extra_type: "no-ball" };
const legalBalls = [2, 2, 1, 1, 1, 0].map((runs, index) => ({
    ...firstBall, runs_batter: runs, ball_in_over: index + 1
}));

before(async () => {
    process.env.JWT_SECRET = "prediction-integration-test-secret";
    mock.method(pool, "query", (sql, params) => db.query(sql, params));
    mock.method(pool, "connect", async () => {
        // PGlite runs one PostgreSQL session. Hold it for each checked-out transaction.
        const previous = transactionQueue;
        const available = Promise.withResolvers();
        transactionQueue = available.promise;
        await previous;

        return { query: (sql, params) => db.query(sql, params), release: available.resolve };
    });

    await installTestSchema(db);
    await db.exec(`
        INSERT INTO matches (id, title, team_a, team_b, status) VALUES
            ('demo', 'Demo match', 'Team A', 'Team B', 'live'),
            ('finished', 'Finished match', 'Team C', 'Team D', 'completed');
    `);

    for (const name of ["Alice", "Ben", "Cara", "Dee", "Admin"]) {
        const role = name === "Admin" ? "admin" : "fan";
        const { rows: [user] } = await db.query(
            `INSERT INTO users (name, email, password_hash, role)
             VALUES ($1, $2, 'unused-test-hash', $3) RETURNING id`,
            [name, `${name.toLowerCase()}@example.test`, role]
        );
        const token = jwt.sign({ sub: String(user.id), role }, process.env.JWT_SECRET, { algorithm: "HS256" });
        users[name] = { id: user.id, token };
    }

    server = createHttpServer({ ai: { enabled: false } });
    const listening = once(server, "listening");
    server.listen(0, "127.0.0.1");
    await listening;
    baseUrl = `http://127.0.0.1:${server.address().port}/api/matches`;
});

after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    mock.restoreAll();
    if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousJwtSecret;
    await db.close();
});

function predict(user, data, matchId = "demo") {
    const headers = { "Content-Type": "application/json" };
    if (user) headers.Authorization = `Bearer ${user.token}`;
    return fetch(`${baseUrl}/${matchId}/predictions`, {
        method: "POST",
        headers,
        body: JSON.stringify(data)
    });
}

async function myPredictions(user) {
    const response = await fetch(`${baseUrl}/demo/predictions`, {
        headers: { Authorization: `Bearer ${user.token}` }
    });
    assert.equal(response.status, 200);
    return response.json();
}

async function leaderboard() {
    const response = await fetch(`${baseUrl}/demo/leaderboard`);
    assert.equal(response.status, 200);
    return response.json();
}

async function watchMatch(t, since = 0) {
    const { port } = server.address();
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=${since}`);
    const messages = [];
    socket.on("message", data => messages.push(JSON.parse(data)));
    t.after(async () => {
        if (socket.readyState === WebSocket.CLOSED) return;
        const closed = once(socket, "close");
        socket.terminate();
        await closed;
    });
    await once(socket, "open");
    return { socket, messages };
}

async function waitForMessage(client, matches) {
    const signal = AbortSignal.timeout(5_000);
    while (!client.messages.some(matches)) await once(client.socket, "message", { signal });
    return client.messages.find(matches);
}

async function overlapWrites(t, first, second) {
    const connect = pool.connect;
    const firstLocked = Promise.withResolvers();
    const releaseFirst = Promise.withResolvers();
    const secondWaiting = Promise.withResolvers();
    let connections = 0;
    const locks = [];
    const patch = t.mock.method(pool, "connect", async () => {
        const order = ++connections;
        if (order === 2) secondWaiting.resolve();
        const client = await connect();

        return {
            ...client,
            async query(sql, params) {
                const result = await client.query(sql, params);
                if (sql.endsWith("FOR UPDATE")) {
                    locks.push([sql, params]);
                    if (order === 1) {
                        firstLocked.resolve();
                        await releaseFirst.promise;
                    }
                }
                return result;
            }
        };
    });

    try {
        const firstResult = first();
        await Promise.race([
            firstLocked.promise,
            firstResult.then(() => assert.fail("The first transaction did not lock the match"))
        ]);
        const secondResult = second();
        await Promise.race([
            secondWaiting.promise,
            secondResult.then(() => assert.fail("The second transaction did not wait for a connection"))
        ]);
        releaseFirst.resolve();
        const results = await Promise.all([firstResult, secondResult]);
        assert.deepEqual(locks, Array(2).fill(["SELECT * FROM matches WHERE id = $1 FOR UPDATE", ["demo"]]));
        return results;
    } finally {
        releaseFirst.resolve();
        patch.mock.restore();
    }
}

test("scoring matches all nine outcomes and bucket boundaries", () => {
    assert.deepEqual(
        predictionBuckets.map(predicted => predictionBuckets.map(actual => scorePrediction(predicted, actual))),
        [[10, 3, 0], [3, 10, 3], [0, 3, 10]]
    );
    assert.deepEqual([0, 5, 6, 10, 11].map(bucketForRuns), ["0-5", "0-5", "6-10", "6-10", "11+"]);
});

test("predictions migration enables RLS and withholds direct client access", async () => {
    const { rows: [access] } = await db.query(`
        SELECT relrowsecurity,
               has_table_privilege('anon', 'public.predictions', 'SELECT') AS anon_read,
               has_table_privilege('authenticated', 'public.predictions', 'INSERT') AS authenticated_write
        FROM pg_class WHERE oid = 'public.predictions'::regclass
    `);
    assert.deepEqual(access, { relrowsecurity: true, anon_read: false, authenticated_write: false });
});

test("predictions validate fan identity, match, target, bucket, and uniqueness", async () => {
    const choice = { ...firstOver, bucket: "11+" };
    assert.equal((await predict(null, choice)).status, 401);
    assert.equal((await predict(users.Admin, choice)).status, 403);
    assert.equal((await predict(users.Alice, { ...choice, bucket: "1-10" })).status, 400);
    assert.equal((await predict(users.Alice, { ...choice, over: 2 })).status, 400);
    assert.equal((await predict(users.Alice, { ...choice, innings: 3 })).status, 400);
    assert.equal((await predict(users.Alice, choice, "unknown")).status, 404);
    assert.equal((await predict(users.Alice, choice, "finished")).status, 409);
    assert.equal((await fetch(`${baseUrl}/demo/predictions`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/unknown/leaderboard`)).status, 404);

    const response = await predict(users.Alice, { ...choice, user_id: users.Admin.id });
    assert.equal(response.status, 201);
    const { prediction } = await response.json();
    assert.equal(prediction.user_id, users.Alice.id);
    assert.equal(prediction.cycle_id, 1);
    assert.equal(prediction.status, "pending");
    assert.equal(prediction.points, null);

    const duplicate = await predict(users.Alice, { ...choice, bucket: "6-10" });
    assert.equal(duplicate.status, 409);
    assert.equal((await duplicate.json()).message, "Prediction already submitted");
    await assert.rejects(db.query(
        `INSERT INTO predictions (user_id, match_id, cycle_id, innings, over_number, bucket)
         VALUES ($1, 'demo', 1, 1, 0, '0-5')`,
        [users.Alice.id]
    ), { code: "23505", constraint: "predictions_one_per_over" });

    assert.deepEqual((await myPredictions(users.Ben)).predictions, []);
    for (const [name, bucket] of [["Ben", "6-10"], ["Cara", "0-5"], ["Dee", "11+"]]) {
        assert.equal((await predict(users[name], { ...firstOver, bucket })).status, 201);
    }
    assert.deepEqual((await myPredictions(users.Alice)).predictions, [prediction]);
    assert.deepEqual(await leaderboard(), { matchId: "demo", cycleId: 1, leaderboard: [] });
});

test("an overlapping prediction loses to a first-delivery wide that takes the match lock", { timeout: 10_000 }, async t => {
    const [delivery, response] = await overlapWrites(t,
        () => recordBall("demo", wide),
        () => predict(users.Ben, { ...firstOver, bucket: "6-10" })
    );
    assert.equal(delivery.is_legal, false);
    assert.equal(delivery.seq, 1);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).message, "Over has already started");
});

test("six legal balls settle once with extras and publish the ranked leaderboard after the ball", { timeout: 15_000 }, async t => {
    const client = await watchMatch(t);
    await recordBall("demo", noBall);
    for (const ball of legalBalls.slice(0, 5)) await recordBall("demo", ball);
    await waitForMessage(client, message => message.type === "ball" && message.seq === 7);
    assert.equal((await myPredictions(users.Alice)).predictions[0].status, "pending");
    assert.deepEqual((await leaderboard()).leaderboard, []);
    assert.ok(client.messages.every(message => message.type === "ball"));

    // The fixture's deferred foreign key rejects this delivery during COMMIT, after settlement.
    await assert.rejects(recordBall("demo", {
        ...legalBalls[5], is_wicket: true, wicket_type: "invalid-test-wicket"
    }), { code: "23503" });
    assert.equal((await myPredictions(users.Alice)).predictions[0].status, "pending");
    assert.deepEqual((await leaderboard()).leaderboard, []);

    const leaderboardReading = Promise.withResolvers();
    const finishRead = Promise.withResolvers();
    const query = pool.query;
    const pause = t.mock.method(pool, "query", async (sql, params) => {
        if (sql.includes("AS exact_predictions")) {
            leaderboardReading.resolve();
            await finishRead.promise;
        }
        return query(sql, params);
    });

    let last;
    try {
        last = await recordBall("demo", legalBalls[5]);
        assert.equal(last.seq, 8);
        await waitForMessage(client, message => message.type === "ball" && message.seq === last.seq);
        await leaderboardReading.promise;
        assert.ok(client.messages.every(message => message.type === "ball"));
    } finally {
        pause.mock.restore();
        finishRead.resolve();
    }

    const update = await waitForMessage(client, message => message.type === "leaderboard");
    assert.equal(update.seq, undefined);
    assert.deepEqual(client.messages.filter(message => message.type === "ball").map(ball => ball.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
    const expected = {
        matchId: "demo", cycleId: 1,
        leaderboard: [["Alice", 10, 1], ["Dee", 10, 1], ["Ben", 3, 0], ["Cara", 0, 0]].map(
            ([name, totalPoints, exactPredictions], index) => ({
                rank: index + 1, userId: users[name].id, userName: name,
                totalPoints, settledPredictions: 1, exactPredictions
            })
        )
    };
    assert.deepEqual(update, { type: "leaderboard", ...expected });
    assert.deepEqual(await leaderboard(), expected);

    const { predictions: [settled] } = await myPredictions(users.Alice);
    assert.equal(settled.actual_runs, 11);
    assert.equal(settled.actual_bucket, "11+");
    assert.equal(settled.status, "settled");
    assert.ok(settled.settled_at);
    await withLockedMatch("demo", dbClient => settleOver(dbClient, last));
    assert.deepEqual((await myPredictions(users.Alice)).predictions, [settled]);
    assert.deepEqual(await leaderboard(), expected);
});

test("a prediction that takes the match lock first succeeds before a legal delivery", { timeout: 10_000 }, async t => {
    const [response, delivery] = await overlapWrites(t,
        () => predict(users.Alice, { innings: 1, over: 1, bucket: "6-10" }),
        () => recordBall("demo", demoDeliveries[7])
    );
    assert.equal(response.status, 201);
    assert.equal(delivery.over_number, 1);
    assert.equal(delivery.is_legal, true);
    const late = await predict(users.Cara, { innings: 1, over: 1, bucket: "0-5" });
    assert.equal(late.status, 409);
});

test("cycle rollover resets the live leaderboard and isolates historical predictions", { timeout: 10_000 }, async t => {
    for (const ball of demoDeliveries.slice(8)) await recordBall("demo", ball);
    const client = await watchMatch(t, 27);
    const choice = { innings: 1, over: 1, bucket: "0-5" };
    const [delivery, stale] = await overlapWrites(t,
        () => simulateNextBall(),
        () => predict(users.Alice, { ...choice, cycleId: 1 })
    );
    assert.equal(delivery.seq, 28);
    assert.equal(delivery.cycle_id, 2);
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).message, "Match cycle has changed");

    const update = await waitForMessage(client, message => message.type === "leaderboard");
    assert.deepEqual(update, { type: "leaderboard", matchId: "demo", cycleId: 2, leaderboard: [] });
    assert.deepEqual(await leaderboard(), { matchId: "demo", cycleId: 2, leaderboard: [] });
    assert.deepEqual((await myPredictions(users.Alice)).predictions, []);

    const current = await predict(users.Alice, { ...choice, cycleId: 2 });
    assert.equal(current.status, 201);
    assert.equal((await current.json()).prediction.cycle_id, 2);

    const { rows } = await db.query(
        `SELECT cycle_id, status FROM predictions
         WHERE user_id = $1 AND match_id = 'demo' AND innings = 1 AND over_number = 1
         ORDER BY cycle_id`,
        [users.Alice.id]
    );
    assert.deepEqual(rows, [{ cycle_id: 1, status: "settled" }, { cycle_id: 2, status: "pending" }]);

    const allTime = await fetch(`${baseUrl}/demo/leaderboard?scope=all`);
    const historical = await allTime.json();
    assert.equal(allTime.status, 200);
    assert.equal(historical.scope, "all");
    assert.equal(historical.leaderboard[0].userId, users.Alice.id);
    assert.equal(historical.leaderboard[0].totalPoints, 20);
    assert.equal(historical.leaderboard[0].settledPredictions, 2);
    assert.equal((await fetch(`${baseUrl}/demo/leaderboard?scope=invalid`)).status, 400);
});
