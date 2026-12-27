import { setTimeout as delay } from "node:timers/promises";
import pool from "../config/db.js";
import { AiRequestError, logAiFailure } from "./ai.service.js";
import { ballEvents } from "./ball.service.js";
import { publishMatchUpdate } from "./match-updates.js";

const MAX_ACTIVE = 2;
const MAX_PENDING = 24;
const MAX_CACHED_LINES = 128;
const WARNING_INTERVAL_MS = 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

export function describeDelivery(ball) {
    const batterRuns = `${ball.runs_batter} batter ${ball.runs_batter === 1 ? "run" : "runs"}`;
    const extras = `${ball.runs_extras} ${ball.runs_extras === 1 ? "extra" : "extras"}`;
    const extra = ball.extra_type ? ` (${ball.extra_type})` : "";
    const wicket = ball.is_wicket
        ? ` ${ball.dismissed_player ? `${ball.dismissed_player} was dismissed` : "A wicket fell"}.`
        : "";
    return `${ball.batter} faced ${ball.bowler} for ${batterRuns} and ${extras}${extra}.${wicket}`;
}

function countPattern(number) {
    const word = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"][number];
    return word ? `(?:${number}|${word})` : String(number);
}

function groundedCommentary(line, ball) {
    if (typeof line !== "string" || line.length > 180 || /[\r\n]/.test(line)) return null;

    const batter = RegExp.escape(ball.batter);
    const bowler = RegExp.escape(ball.bowler);
    const runs = countPattern(ball.runs_batter);
    const extras = countPattern(ball.runs_extras);
    const patterns = [];

    if (ball.is_wicket) {
        patterns.push("A wicket falls");
        if (ball.dismissed_player) {
            patterns.push(`${RegExp.escape(ball.dismissed_player)} (?:is dismissed|is out|falls)`);
        }
    }
    if (ball.runs_extras > 0) {
        const extraRuns = ball.runs_extras === 1 ? "extra run" : "extra runs";
        patterns.push(`The delivery adds ${extras} ${extraRuns}`);
        if (ball.extra_type === "wide" || ball.extra_type === "no-ball") {
            patterns.push(`${bowler} (?:bowls|delivers) a ${ball.extra_type} for ${extras} ${extraRuns}`);
        }
    }
    if (ball.runs_batter > 0) {
        const batterRuns = ball.runs_batter === 1 ? "run" : "runs";
        patterns.push(`${batter} (?:scores|takes|collects) ${runs} ${batterRuns} (?:off|from|against) ${bowler}`);
    }
    if (patterns.length === 0 && ball.is_legal) {
        patterns.push(`${bowler} (?:bowls|delivers) a dot ball to ${batter}`);
    }

    const text = line.trim();
    return patterns.some(pattern => new RegExp(`^${pattern}[.!]$`, "i").test(text)) ? text : null;
}

async function generateLine(ai, ball, delivery) {
    async function attempt() {
        const line = groundedCommentary(await ai.generateCommentary(delivery), ball);
        if (!line) throw new AiRequestError("ungrounded_commentary");
        return line;
    }

    try {
        return await attempt();
    } catch (error) {
        if (!error.retryable) throw error;
        await delay(350);
        return attempt();
    }
}

export function createCommentaryCache(ai, capacity = MAX_CACHED_LINES) {
    const lines = new Map();
    const inFlight = new Map();

    return function getLine(ball, { cacheOnly = false } = {}) {
        const delivery = {
            batter: ball.batter, bowler: ball.bowler, innings: ball.innings,
            over: ball.over_number, ballInOver: ball.ball_in_over,
            runsBatter: ball.runs_batter, runsExtras: ball.runs_extras, extraType: ball.extra_type,
            legal: ball.is_legal, wicket: ball.is_wicket, wicketType: ball.wicket_type, dismissedPlayer: ball.dismissed_player
        };
        // Serialize exactly the facts sent to the model. Delivery identity stays out of the cache key.
        const key = JSON.stringify(delivery);
        const saved = lines.get(key);
        if (saved !== undefined) {
            lines.delete(key);
            lines.set(key, saved);
            return Promise.resolve(saved);
        }
        if (inFlight.has(key)) return inFlight.get(key);
        if (cacheOnly) return null;

        const job = generateLine(ai, ball, delivery).then(line => {
            lines.set(key, line);
            if (lines.size > capacity) lines.delete(lines.keys().next().value);
            return line;
        }).finally(() => inFlight.delete(key));
        inFlight.set(key, job);
        return job;
    };
}

export function startCommentary(ai) {
    const getLine = createCommentaryCache(ai);
    const pending = new Map();
    const active = new Set();
    let scheduled;
    let wakeup;
    let wakeAt;
    let resumeAt = 0;
    let nextWarningAt = 0;
    let closed = false;

    function warn(report) {
        if (Date.now() < nextWarningAt) return;
        nextWarningAt = Date.now() + WARNING_INTERVAL_MS;
        report();
    }

    async function generateAndSave(key, ball, line) {
        let commentary;
        try {
            commentary = await line;
        } catch (error) {
            if (closed) return;
            if (error instanceof AiRequestError && error.retryAt !== undefined) {
                resumeAt = Math.max(resumeAt, error.retryAt);
                if (pending.size < MAX_PENDING) pending.set(key, ball);
                return;
            }
            warn(() => logAiFailure("Commentary generation", error));
            commentary = `Fallback: ${describeDelivery(ball)}`;
        }

        if (closed) return;
        const { rows } = await pool.query(
            `UPDATE balls SET commentary = $3
             WHERE match_id = $1 AND seq = $2 AND commentary IS NULL
             RETURNING seq`,
            [ball.match_id, ball.seq, commentary]
        );
        if (rows.length > 0 && !closed) {
            publishMatchUpdate({ type: "commentary", matchId: ball.match_id, seq: Number(ball.seq), commentary });
        }
    }

    function drain() {
        scheduled = undefined;
        const cacheOnly = Date.now() < resumeAt;
        for (const [key, ball] of pending) {
            if (closed || active.size >= MAX_ACTIVE) break;
            const line = getLine(ball, { cacheOnly });
            if (!line) continue;
            pending.delete(key);
            active.add(key);
            generateAndSave(key, ball, line).catch(() => warn(() => console.warn("Failed to persist ball commentary")))
                .finally(() => {
                    active.delete(key);
                    schedule();
                });
        }

        if (pending.size && cacheOnly && Number.isFinite(resumeAt) && wakeAt !== resumeAt) {
            clearTimeout(wakeup);
            wakeAt = resumeAt;
            wakeup = setTimeout(() => {
                wakeAt = undefined;
                schedule();
            }, Math.min(MAX_TIMER_MS, Math.max(1, resumeAt - Date.now())));
            wakeup.unref();
        }
    }

    function schedule() {
        if (closed || scheduled || pending.size === 0 || active.size >= MAX_ACTIVE) return;
        scheduled = setImmediate(drain);
    }

    function enqueue(ball) {
        const key = `${ball.match_id}:${ball.seq}`;
        if (closed || ball.commentary !== null || active.has(key) || pending.has(key)) return;

        if (pending.size >= MAX_PENDING) {
            pending.delete(pending.keys().next().value);
            if (Date.now() >= resumeAt) warn(() => console.warn("Commentary queue full. Dropped the oldest pending delivery."));
        }
        pending.set(key, ball);
        schedule();
    }

    ballEvents.on("committed", enqueue);
    // Limit restart recovery to recent deliveries in current cycles.
    pool.query(
        `SELECT b.* FROM matches m
         JOIN balls b ON b.match_id = m.id AND b.cycle_id = m.cycle_id
         WHERE b.commentary IS NULL AND b.created_at >= now() - interval '2 minutes'
         ORDER BY b.created_at DESC, b.seq DESC LIMIT 12`
    ).then(({ rows }) => rows.reverse().forEach(enqueue))
        .catch(() => console.warn("Failed to recover pending commentary"));

    return () => {
        closed = true;
        clearImmediate(scheduled);
        clearTimeout(wakeup);
        pending.clear();
        ballEvents.off("committed", enqueue);
    };
}
