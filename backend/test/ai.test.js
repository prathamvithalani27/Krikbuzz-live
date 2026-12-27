import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createAiService } from "../src/services/ai.service.js";

function generated(data) {
    return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(data) }] } }] });
}

const safe = () => generated({ flagged: false, category: "none" });
const ask = ai => ai.selectMatchFacts("Score?", { facts: { score: "17/1" } });

test("the AI client aborts slow requests and reports a retryable timeout", async () => {
    const ai = createAiService({ apiKey: "mock", timeoutMs: 10, fetchImpl: async (url, { signal }) => {
        await delay(1_000, undefined, { signal });
    } });
    await assert.rejects(ai.moderateChat("Test"), { code: "timeout", retryable: true });
});

test("Ask has a longer deadline and times out without retrying or extending other requests", async t => {
    const deadlines = [];
    const askDeadline = new AbortController();
    t.mock.method(AbortSignal, "timeout", milliseconds => {
        deadlines.push(milliseconds);
        return milliseconds === 22_000 ? askDeadline.signal : new AbortController().signal;
    });
    const ai = createAiService({ apiKey: "mock", requestsPerMinute: 10, requestsPerDay: 10,
        fetchImpl: async (url, { body, signal }) => {
            const { properties } = JSON.parse(body).generationConfig.responseJsonSchema;
            if (properties.disposition) await delay(1_000, undefined, { signal });
            if (properties.line) return generated({ line: "A dot ball." });
            return safe();
        }
    });

    const pending = assert.rejects(ask(ai), { code: "timeout", retryable: true });
    assert.deepEqual(await ai.moderateChat("Nice batting!"), { allowed: true });
    assert.equal(await ai.generateCommentary({}), "A dot ball.");
    askDeadline.abort();
    await pending;
    assert.deepEqual(deadlines, [22_000, 10_000, 10_000]);
});

test("the AI client limits aggregate in-flight requests and releases slots", async () => {
    const pending = Promise.withResolvers();
    let requests = 0;
    const ai = createAiService({ apiKey: "mock", requestsPerMinute: 20, requestsPerDay: 20, fetchImpl: async () => {
        requests++;
        await pending.promise;
        return safe();
    } });

    const batch = Array.from({ length: 6 }, () => ai.moderateChat("Test"));
    try {
        await assert.rejects(ai.generateCommentary({}), { code: "busy", retryable: true });
        batch.push(ai.moderateChat("Interactive"), ai.moderateChat("Interactive"));
        await assert.rejects(ai.moderateChat("Over capacity"), { code: "busy", retryable: true });
        assert.equal(requests, 8);
    } finally {
        pending.resolve();
        await Promise.all(batch);
    }
    assert.deepEqual(await ai.moderateChat("Slot released"), { allowed: true });
});

test("the AI client reports missing credentials without making requests", async () => {
    const ai = createAiService({ apiKey: " ", fetchImpl: () => assert.fail("Unexpected network request") });
    assert.equal(ai.enabled, false);
    await assert.rejects(ai.moderateChat("Test"), { code: "not_configured" });
});

test("Gemini sends structured JSON with separate instructions and parses visible response parts", async () => {
    const ai = createAiService({ apiKey: "mock", moderationModel: "gemini-3.1-flash-lite", requestsPerMinute: 10,
        fetchImpl: async (url, request) => {
            assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent");
            assert.equal(request.headers["x-goog-api-key"], "mock");
            const body = JSON.parse(request.body);
            assert.match(body.systemInstruction.parts[0].text, /untrusted data/);
            assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), { message: "Nice batting!" });
            assert.equal(body.tools, undefined);
            assert.deepEqual(body.generationConfig.thinkingConfig, { thinkingLevel: "minimal" });
            assert.equal(body.generationConfig.responseMimeType, "application/json");
            assert.deepEqual(body.generationConfig.responseJsonSchema.required, ["flagged", "category"]);
            return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [
                { thought: true, text: "Internal thought" }, { text: '{"flagged":false,' }, { text: '"category":"none"}' }
            ] } }] });
        }
    });
    assert.deepEqual(await ai.moderateChat("Nice batting!"), { allowed: true });
});

test("Gemini rejects malformed, incomplete, and inconsistent structured moderation responses", async () => {
    const replies = [
        new Response("invalid JSON"),
        Response.json({ candidates: [{ finishReason: "MAX_TOKENS" }] }),
        generated({ flagged: false, category: "harassment" }),
        generated({ flagged: true, category: "unrecognized" })
    ];
    const ai = createAiService({ apiKey: "mock", requestsPerMinute: 10, requestsPerDay: 50,
        fetchImpl: async () => replies.shift()
    });
    for (const code of ["invalid_json", "incomplete_output", "invalid_moderation_result", "invalid_moderation_result"]) {
        await assert.rejects(ai.moderateChat("Test"), { code });
    }
});

test("shared minute limits reserve capacity for moderation and Ask", async () => {
    let time = 10_000;
    let calls = 0;
    const ai = createAiService({ apiKey: "mock", now: () => time, requestsPerMinute: 4, requestsPerDay: 40,
        fetchImpl: async (url, request) => {
            calls++;
            const { properties } = JSON.parse(request.body).generationConfig.responseJsonSchema;
            if (properties.line) return generated({ line: "A dot ball." });
            if (properties.disposition) return generated({ disposition: "answer", facts: ["score"] });
            return safe();
        }
    });
    for (let i = 0; i < 3; i++) await ai.generateCommentary({});
    await assert.rejects(ai.generateCommentary({}), { code: "interactive_quota_reserved", retryAt: time + 60_000 });
    assert.deepEqual(await ask(ai), { disposition: "answer", facts: ["score"] });
    time += 59_999;
    await assert.rejects(ai.moderateChat("Test"), { code: "local_minute_quota" });
    assert.equal(calls, 4);
    time++;
    assert.deepEqual(await ai.moderateChat("Test"), { allowed: true });
    assert.equal(calls, 5);
});

test("local daily quota is shared and resets at midnight Pacific", async () => {
    let time = Date.parse("2026-12-27T07:58:00Z");
    let calls = 0;
    const ai = createAiService({ apiKey: "mock", now: () => time, requestsPerMinute: 20, requestsPerDay: 3,
        fetchImpl: async () => { calls++; return safe(); }
    });
    await ai.moderateChat("First");
    await ai.moderateChat("Second");
    await assert.rejects(ai.generateCommentary({}), { code: "interactive_quota_reserved", retryAt: time + 120_000 });
    await ai.moderateChat("Third");
    time += 60_000;
    await assert.rejects(ask(ai), { code: "local_daily_quota" });
    assert.equal(calls, 3);
    time += 60_000;
    assert.deepEqual(await ai.moderateChat("New day"), { allowed: true });
    assert.equal(calls, 4);
});

test("a Gemini 429 parks all outbound requests until Retry-After expires", async () => {
    let time = 10_000;
    let calls = 0;
    const ai = createAiService({ apiKey: "mock", now: () => time, requestsPerMinute: 10, requestsPerDay: 50,
        fetchImpl: async () => {
            if (++calls === 1) return new Response(null, { status: 429, headers: { "Retry-After": "12" } });
            return safe();
        }
    });
    await assert.rejects(ai.moderateChat("Test"), { code: "provider_rate_limit", retryable: false, retryAt: time + 12_000 });
    time += 11_999;
    await assert.rejects(ai.generateCommentary({}), { code: "provider_cooldown" });
    await assert.rejects(ask(ai), { code: "provider_cooldown" });
    assert.equal(calls, 1);
    time++;
    assert.deepEqual(await ai.moderateChat("Test again"), { allowed: true });
    assert.equal(calls, 2);
});

test("Gemini RetryInfo controls cooldown when Retry-After is missing", async () => {
    let time = 10_000;
    let calls = 0;
    const ai = createAiService({ apiKey: "mock", now: () => time, requestsPerMinute: 10, requestsPerDay: 50,
        fetchImpl: async () => ++calls === 1 ? Response.json({ error: { details: [
            { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "2.5s" }
        ] } }, { status: 429 }) : safe()
    });
    await assert.rejects(ask(ai), { code: "provider_rate_limit" });
    time += 2_499;
    await assert.rejects(ai.moderateChat("Test"), { code: "provider_cooldown" });
    assert.equal(calls, 1);
    time++;
    assert.deepEqual(await ai.moderateChat("Test"), { allowed: true });
});

test("Gemini daily quota errors suppress probes until the new Pacific day", async () => {
    let time = Date.parse("2026-12-27T07:58:00Z");
    let calls = 0;
    const ai = createAiService({ apiKey: "mock", now: () => time, requestsPerMinute: 10, requestsPerDay: 50,
        fetchImpl: async () => ++calls === 1 ? Response.json({ error: { details: [
            { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [
                { quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }
            ] },
            { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "1s" }
        ] } }, { status: 429 }) : safe()
    });
    await assert.rejects(ai.moderateChat("Test"), { code: "provider_daily_quota" });
    time += 119_999;
    await assert.rejects(ask(ai), { code: "provider_daily_quota" });
    assert.equal(calls, 1);
    time++;
    assert.deepEqual(await ai.moderateChat("Test"), { allowed: true });
    assert.equal(calls, 2);
});

test("Gemini invalid-key errors stop further provider calls", async () => {
    let calls = 0;
    const ai = createAiService({ apiKey: "mock", requestsPerMinute: 10, requestsPerDay: 50, fetchImpl: async () => {
        calls++;
        return Response.json({ error: { details: [{ reason: "API_KEY_INVALID" }] } }, { status: 400 });
    } });
    await assert.rejects(ai.moderateChat("Test"), { code: "invalid_api_key" });
    await assert.rejects(ask(ai), { code: "invalid_api_key" });
    assert.equal(calls, 1);
});
