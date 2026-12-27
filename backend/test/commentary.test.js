import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import pool from "../src/config/db.js";
import { demoDeliveries } from "../src/data/demo.deliveries.js";
import { AiRequestError, createAiService } from "../src/services/ai.service.js";
import { ballEvents } from "../src/services/ball.service.js";
import { createCommentaryCache, startCommentary } from "../src/services/commentary.service.js";
import { matchUpdates } from "../src/services/match-updates.js";

const firstBall = {
    id: 5, match_id: "demo", cycle_id: 1, seq: 1, created_at: "2026-12-27T00:00:00Z",
    batter: "Batter A", bowler: "Bowler B", innings: 1, over_number: 0, ball_in_over: 1,
    runs_batter: 4, runs_extras: 0, extra_type: null, is_legal: true,
    is_wicket: false, wicket_type: null, dismissed_player: null
};
const line = "Batter A takes four runs off Bowler B.";

test("commentary misses include all model facts, then identical facts hit across cycles", async () => {
    const calls = [];
    const getLine = createCommentaryCache({ generateCommentary: async facts => { calls.push(facts); return line; } });

    assert.equal(await getLine(firstBall), line);
    assert.equal(await getLine({ ...firstBall, cycle_id: 2, id: 31, seq: 27, created_at: "later" }), line);
    assert.deepEqual(calls, [{
        batter: "Batter A", bowler: "Bowler B", innings: 1, over: 0, ballInOver: 1,
        runsBatter: 4, runsExtras: 0, extraType: null, legal: true, wicket: false, wicketType: null, dismissedPlayer: null
    }]);
    assert.equal(await getLine({ ...firstBall, ball_in_over: 2 }), line);
    assert.equal(calls.length, 2);
});

test("concurrent identical commentary misses share one provider call", async () => {
    const pending = Promise.withResolvers();
    let calls = 0;
    const getLine = createCommentaryCache({ generateCommentary: () => { calls++; return pending.promise; } });
    const first = getLine(firstBall);
    const second = getLine({ ...firstBall, seq: 27, cycle_id: 2 });
    assert.equal(calls, 1);
    pending.resolve(line);
    assert.deepEqual(await Promise.all([first, second]), [line, line]);
});

test("the full 26-delivery script uses only one cycle's worth of model requests", async () => {
    let calls = 0;
    const getLine = createCommentaryCache({ generateCommentary: async delivery => {
        calls++;
        if (delivery.wicket) return "A wicket falls.";
        if (delivery.extraType === "wide") return `The delivery adds ${delivery.runsExtras} extra run.`;
        if (delivery.runsBatter === 0) return `${delivery.bowler} bowls a dot ball to ${delivery.batter}.`;
        const runs = delivery.runsBatter === 1 ? "one run" : `${delivery.runsBatter} runs`;
        return `${delivery.batter} takes ${runs} off ${delivery.bowler}.`;
    } });
    for (let cycle = 1; cycle <= 2; cycle++) {
        for (const [index, delivery] of demoDeliveries.entries()) {
            await getLine({ ...delivery, cycle_id: cycle, seq: (cycle - 1) * 26 + index + 1 });
        }
    }
    assert.equal(calls, 26);
});

test("commentary cache evicts the least recently used line at capacity", async () => {
    const calls = [];
    const getLine = createCommentaryCache({ generateCommentary: async facts => { calls.push(facts.ballInOver); return line; } }, 2);
    for (const position of [1, 2, 1, 3, 1, 2]) await getLine({ ...firstBall, ball_in_over: position });
    assert.deepEqual(calls, [1, 2, 3, 2]);
});

test("provider failures and ungrounded commentary are not cached", async () => {
    let calls = 0;
    const getLine = createCommentaryCache({ generateCommentary: async () => {
        if (++calls === 1) throw new AiRequestError("provider_rate_limit");
        if (calls === 2) return "A huge crowd celebrates the shot.";
        return line;
    } });
    await assert.rejects(getLine(firstBall), { code: "provider_rate_limit" });
    await assert.rejects(getLine(firstBall), { code: "ungrounded_commentary" });
    assert.equal(await getLine(firstBall), line);
    assert.equal(await getLine(firstBall), line);
    assert.equal(calls, 3);
});

test("the commentary worker pauses quota misses, serves cache hits and resumes after the window", { timeout: 6_000 }, async t => {
    let clockOffset = -60_000 + 1_500;
    let calls = 0;
    let admissions = 0;
    const paused = Promise.withResolvers();
    const warnings = t.mock.method(console, "warn", () => {});
    t.mock.method(pool, "query", async (sql, params) => ({ rows: params ? [{ seq: params[1] }] : [] }));
    const ai = createAiService({ apiKey: "mock", requestsPerMinute: 2, requestsPerDay: 20,
        now: () => Date.now() + clockOffset,
        fetchImpl: async () => {
            calls++;
            return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({ line }) }] } }] });
        }
    });
    const stop = startCommentary({
        async generateCommentary(delivery) {
            admissions++;
            try {
                return await ai.generateCommentary(delivery);
            } catch (error) {
                paused.resolve(error.code);
                throw error;
            }
        }
    });
    t.after(stop);
    const signal = AbortSignal.timeout(5_000);
    const emitBall = ball => ballEvents.emit("committed", { ...ball, commentary: null });
    const first = once(matchUpdates, "update", { signal });
    emitBall(firstBall);
    assert.equal((await first)[0].seq, 1);

    clockOffset = 0;
    emitBall({ ...firstBall, seq: 2, ball_in_over: 2 });
    assert.equal(await paused.promise, "interactive_quota_reserved");

    const cached = once(matchUpdates, "update", { signal });
    emitBall({ ...firstBall, cycle_id: 2, seq: 3 });
    assert.deepEqual((await cached)[0], { type: "commentary", matchId: "demo", seq: 3, commentary: line });
    assert.equal(calls, 1);
    assert.equal(admissions, 2);

    const [resumed] = await once(matchUpdates, "update", { signal });
    assert.equal(resumed.seq, 2);
    assert.equal(resumed.commentary, line);
    assert.equal(calls, 2);
    assert.equal(admissions, 3);
    assert.equal(warnings.mock.callCount(), 0);
});
