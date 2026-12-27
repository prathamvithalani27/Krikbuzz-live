import { WebSocket, WebSocketServer } from "ws";
import pool from "./config/db.js";
import { ballEvents, getBallsSince } from "./services/ball.service.js";
import { getLeaderboard } from "./services/leaderboard.service.js";
import { matchUpdates } from "./services/match-updates.js";

const REPLAY_BATCH_SIZE = 250;
const MAX_PENDING_BALLS = 1_000;
const MAX_PENDING_UPDATES = 100;
const MAX_BUFFERED_BYTES = 1024 * 1024;
const HEARTBEAT_INTERVAL_MS = 30_000;

function sendMessage(socket, message, onSent) {
    if (socket.readyState !== WebSocket.OPEN) {
        onSent?.();
        return false;
    }

    if (socket.bufferedAmount + Buffer.byteLength(message) > MAX_BUFFERED_BYTES) {
        socket.terminate();
        onSent?.();
        return false;
    }

    socket.send(message, onSent);
    return true;
}

function sendBall(subscription, ball, onSent) {
    const seq = Number(ball.seq);
    if (seq <= subscription.lastSeq) {
        onSent?.();
        return;
    }

    const message = JSON.stringify({ ...ball, type: "ball", seq });
    if (sendMessage(subscription.socket, message, onSent)) subscription.lastSeq = seq;
}

async function replayBalls(matchId, subscription) {
    const { socket } = subscription;
    const { rows: [match] } = await pool.query(
        "SELECT last_seq FROM matches WHERE id = $1",
        [matchId]
    );

    if (!match) {
        socket.close(1008, "Match not found");
        return;
    }

    // Replay through a fixed cutoff while the subscription buffers live deliveries.
    while (socket.readyState === WebSocket.OPEN && subscription.lastSeq < match.last_seq) {
        const balls = await getBallsSince(matchId, subscription.lastSeq, {
            through: match.last_seq,
            limit: REPLAY_BATCH_SIZE
        });
        if (balls.length === 0) break;

        for (const ball of balls) {
            if (socket.readyState !== WebSocket.OPEN) return;

            // Let the socket finish each write before queuing more history.
            await new Promise((resolve, reject) => {
                sendBall(subscription, ball, error => error ? reject(error) : resolve());
            });
        }
    }

    // No await here. A new broadcast cannot overtake the buffered deliveries.
    const pending = subscription.pending;
    subscription.pending = null;
    pending.sort((first, second) => first.seq - second.seq);
    for (const ball of pending) sendBall(subscription, ball);

    if (subscription.pendingLeaderboard) {
        sendMessage(socket, subscription.pendingLeaderboard);
        subscription.pendingLeaderboard = null;
    }
    for (const message of subscription.pendingUpdates) sendMessage(socket, message);
    subscription.pendingUpdates.length = 0;
}

export function attachWebSockets(server) {
    const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 4 * 1024 });
    wss.on("error", error => console.error("WebSocket server error", error.code ?? "unknown"));
    const subscriptions = new Map();
    const leaderboardQueues = new Map();

    function broadcastUpdate(update) {
        const subscribers = subscriptions.get(update.matchId);
        if (!subscribers) return;

        const message = JSON.stringify(update);
        for (const subscription of subscribers) {
            if (!subscription.pending) sendMessage(subscription.socket, message);
            else if (subscription.pendingUpdates.length < MAX_PENDING_UPDATES) subscription.pendingUpdates.push(message);
            else subscription.socket.terminate();
        }
    }

    async function publishLeaderboard(matchId, refresh) {
        do {
            refresh.pending = false;
            try {
                const leaderboard = await getLeaderboard(matchId);
                if (!leaderboard) break;
                const message = JSON.stringify({ type: "leaderboard", ...leaderboard });
                for (const subscription of subscriptions.get(matchId) ?? []) {
                    if (subscription.pending) subscription.pendingLeaderboard = message;
                    else sendMessage(subscription.socket, message);
                }
            } catch (error) {
                console.error("Failed to publish leaderboard", error.code ?? "unknown");
            }
        } while (refresh.pending && subscriptions.has(matchId));
        leaderboardQueues.delete(matchId);
    }

    function queueLeaderboard(matchId) {
        const refresh = leaderboardQueues.get(matchId);
        if (refresh) {
            refresh.pending = true;
        } else {
            const next = { pending: false };
            leaderboardQueues.set(matchId, next);
            void publishLeaderboard(matchId, next);
        }
    }

    function broadcast(ball, leaderboardChanged) {
        const subscribers = subscriptions.get(ball.match_id);
        if (!subscribers) return;

        for (const subscription of subscribers) {
            const { socket, pending } = subscription;
            if (socket.readyState !== WebSocket.OPEN || ball.seq <= subscription.lastSeq) continue;

            if (pending) {
                if (pending.length >= MAX_PENDING_BALLS) {
                    socket.terminate();
                } else {
                    pending.push(ball);
                }
            } else {
                sendBall(subscription, ball);
            }
        }

        // Send the delivery immediately and read leaderboard snapshots in commit order.
        if (leaderboardChanged) queueLeaderboard(ball.match_id);
    }

    ballEvents.on("committed", broadcast);
    matchUpdates.on("update", broadcastUpdate);

    wss.on("connection", (socket, request) => {
        socket.on("error", () => socket.terminate());

        const params = URL.parse(request.url, "http://localhost")?.searchParams;
        const matchId = params?.get("matchId");
        const cursor = params?.get("since") ?? "0";
        const since = Number(cursor);

        if (!matchId?.trim() || !/^\d+$/.test(cursor) || since > 2_147_483_647) {
            socket.close(1008, "Invalid matchId or since");
            return;
        }

        socket.isAlive = true;
        socket.on("pong", () => { socket.isAlive = true; });

        if (!subscriptions.has(matchId)) subscriptions.set(matchId, new Set());
        const subscribers = subscriptions.get(matchId);
        const subscription = { socket, lastSeq: since, pending: [], pendingLeaderboard: null, pendingUpdates: [] };
        subscribers.add(subscription);

        socket.once("close", () => {
            subscribers.delete(subscription);
            if (subscribers.size === 0) subscriptions.delete(matchId);
        });

        // Subscribe before the first database read to cover commits during replay.
        replayBalls(matchId, subscription).catch(() => {
            socket.close(1011, "Failed to replay deliveries");
        });
    });

    const heartbeat = setInterval(() => {
        for (const socket of wss.clients) {
            if (socket.readyState !== WebSocket.OPEN) continue;

            if (!socket.isAlive) {
                socket.terminate();
                continue;
            }

            socket.isAlive = false;
            socket.ping();
        }
    }, HEARTBEAT_INTERVAL_MS);
    heartbeat.unref();

    let stopping = false;
    function stopWebSockets() {
        if (stopping) return;
        stopping = true;
        const timeout = setTimeout(() => {
            for (const socket of wss.clients) socket.terminate();
        }, 2_000);
        timeout.unref();
        wss.close(() => clearTimeout(timeout));
        for (const socket of wss.clients) socket.close(1001, "Server restarting");
    }

    server.once("close", stopWebSockets);
    wss.once("close", () => {
        clearInterval(heartbeat);
        ballEvents.off("committed", broadcast);
        matchUpdates.off("update", broadcastUpdate);
    });
    return stopWebSockets;
}
