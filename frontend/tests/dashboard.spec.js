import { expect, test } from "@playwright/test";

const user = { id: 9, name: "Jules Fan", role: "fan" };
const innings = (number, runs, wickets, legalBalls, extras = 0) => ({
    innings: number, runs, wickets, legalBalls, extras,
    overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`, runRate: Number((runs * 6 / legalBalls).toFixed(2))
});
const ball = (seq, changes = {}) => ({
    type: "ball", seq, match_id: "demo", cycle_id: 12, innings: 2, over_number: 0, ball_in_over: 3,
    batter: "Batter A", bowler: "Bowler B", runs_batter: 1, runs_extras: 0,
    is_legal: true, is_wicket: false, extra_type: null, commentary: null, ...changes
});
const snapshot = {
    scorecard: { matchId: "demo", title: "Demo match", teamA: "Lions", teamB: "Tigers", status: "live", cycleId: 12,
        innings: [innings(1, 16, 1, 12), innings(2, 7, 0, 3, 1)] },
    lastSeq: 20, startedOvers: ["1:0", "1:1", "2:0"],
    balls: [ball(19, { ball_in_over: 2, runs_batter: 4 }), ball(20)]
};
const chat = (id, text = "Great over!") => ({ id, text, userId: user.id, userName: user.name, createdAt: "2026-12-27T10:00:00Z" });
const ranking = { rank: 1, userId: user.id, userName: user.name, totalPoints: 10, settledPredictions: 1, exactPredictions: 1 };

async function mockMatch(page, options = {}) {
    const sockets = [];
    const replies = options.replies ?? {};
    const account = options.account ?? user;
    if (options.signedIn) {
        await page.addInitScript(user => {
            localStorage.setItem("krikbuzz.session", JSON.stringify({ token: "test-bearer", userId: user.id, name: user.name }));
        }, account);
    }
    await page.routeWebSocket(/\/ws\?/, socket => sockets.push(socket));
    await page.route("**/api/**", async route => {
        const { pathname, searchParams } = new URL(route.request().url());
        const key = `${route.request().method()} ${pathname}`;
        if (replies[key]) return replies[key](route, searchParams);
        switch (key) {
            case "GET /api/matches/demo/snapshot": return route.fulfill({ json: snapshot });
            case "GET /api/matches/demo/leaderboard":
                return route.fulfill({ json: searchParams.get("scope") === "all"
                    ? { matchId: "demo", scope: "all", leaderboard: [{ ...ranking, totalPoints: 42 }] }
                    : { matchId: "demo", cycleId: 12, leaderboard: [] } });
            case "GET /api/matches/demo/chat": return route.fulfill({ json: { messages: [], nextBefore: null } });
            case "GET /api/matches/demo/predictions": return route.fulfill({ json: { cycleId: 12, predictions: [] } });
            case "GET /api/auth/me": return route.fulfill({ json: { user: { id: account.id, role: account.role } } });
            case "POST /api/auth/signup":
            case "POST /api/auth/login": return route.fulfill({ json: { token: "test-bearer", user: account } });
            default: return route.fulfill({ status: 404, json: { message: "Unknown test endpoint" } });
        }
    });
    return sockets;
}

function send(socket, value) {
    socket.send(JSON.stringify(value));
}

test("renders the snapshot, de-duplicates deliveries, reconnects from the ball cursor and resets cycles", async ({ page }) => {
    let snapshots = 0;
    const sockets = await mockMatch(page, { replies: {
        "GET /api/matches/demo/snapshot": route => route.fulfill({ json: ++snapshots > 2
            ? { ...snapshot, balls: [ball(19, { commentary: "Saved while disconnected." }), ball(20)] }
            : snapshot })
    } });
    await page.goto("/");
    await expect(page.getByRole("region", { name: "Live scorecard" })).toBeVisible();
    await expect(page.getByTestId("live-score")).toHaveText("7/0");
    await expect(page.getByText("Tigers batting")).toBeVisible();
    await expect(page.getByText("Lions 16/1")).toBeVisible();
    await expect(page.getByText("Target 17", { exact: false })).toBeVisible();
    await expect(page.getByLabel("Connection Live")).toBeVisible();
    expect(sockets).toHaveLength(1);
    expect(new URL(sockets[0].url()).searchParams.get("since")).toBe("20");

    send(sockets[0], ball(21));
    send(sockets[0], ball(21));
    send(sockets[0], { type: "commentary", seq: 21, matchId: "demo", commentary: "Fallback: Corrected delivery note." });
    send(sockets[0], { type: "commentary", seq: 999, matchId: "demo", commentary: "Unrelated future note." });
    await expect(page.getByTestId("live-score")).toHaveText("8/0");
    await expect(page.getByTestId("delivery-21")).toHaveCount(1);
    await expect(page.getByTestId("delivery-21")).toContainText("Corrected delivery note.");
    await expect(page.getByTestId("delivery-21")).toContainText("Fallback");

    await sockets[0].close();
    await expect(page.getByLabel("Connection Reconnecting")).toBeVisible();
    await expect.poll(() => sockets.length).toBe(2);
    expect(new URL(sockets[1].url()).searchParams.get("since")).toBe("21");
    await expect(page.getByTestId("delivery-19")).toContainText("Saved while disconnected.");
    send(sockets[1], ball(23, { cycle_id: 13, innings: 1, ball_in_over: 1, runs_batter: 4 }));
    send(sockets[1], ball(22));
    await expect(page.getByTestId("live-score")).toHaveText("4/0");
    await expect(page.getByText("Cycle 13")).toBeVisible();
    await expect(page.getByTestId("delivery-21")).toHaveCount(0);
});

test("authentication gates fan actions, shows passwords on demand and restores and expires a session", async ({ page }) => {
    let expired = false;
    await mockMatch(page, { replies: {
        "GET /api/auth/me": route => expired ? route.fulfill({ status: 401, json: { message: "Expired" } }) :
            route.fulfill({ json: { user: { id: user.id, role: user.role } } }),
        "POST /api/auth/login": route => {
            if (route.request().postDataJSON().password === "incorrect") return route.fulfill({ status: 401, json: { message: "Invalid email or password" } });
            return route.fulfill({ json: { token: "test-bearer", user } });
        }
    } });
    await page.goto("/");
    await expect(page.getByRole("link", { name: "Sign in to chat" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Sign in to ask" })).toBeVisible();
    await page.getByRole("link", { name: "Sign in to predict" }).click();
    await page.getByLabel("Email").fill("fan@example.test");
    await page.getByLabel("Password", { exact: true }).fill("incorrect");
    await page.getByRole("button", { name: "Show password" }).click();
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("type", "text");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("Invalid email or password");
    await page.getByLabel("Password", { exact: true }).fill("test-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Admin", exact: true })).toHaveCount(0);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Admin access required" })).toBeVisible();
    expired = true;
    await page.reload();
    await expect(page.getByRole("alert")).toContainText("session expired");
    await expect(page.getByRole("button", { name: "Simulate next ball" })).toHaveCount(0);
});

test("signup validates input, submits once, and recovers from an error", async ({ page }) => {
    const submitted = [];
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const sockets = await mockMatch(page, { replies: { "POST /api/auth/signup": route => {
        submitted.push(route.request().postDataJSON());
        if (submitted.length === 1) return route.fulfill({ status: 409, json: { message: "Email already registered" } });
        return route.fulfill({ status: 201, json: { token: "new-token", user } });
    } } });
    await page.goto("/signup");
    await page.getByLabel("Display name").fill("Jules Fan");
    await page.getByLabel("Email").fill("newfan@example.test");
    await page.getByLabel("Password", { exact: true }).fill("short");
    await page.getByRole("button", { name: "Create account" }).click();
    expect(submitted).toHaveLength(0);
    await page.getByLabel("Password", { exact: true }).fill("valid-passphrase");
    await page.locator("form").evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
    await expect(page.getByRole("alert")).toContainText("Email already registered");
    expect(submitted).toHaveLength(1);
    expect(sockets).toHaveLength(0);
    await page.getByLabel("Email").fill("different@example.test");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(page.getByLabel("Connection Live")).toBeVisible();
    expect(sockets).toHaveLength(1);
    expect(submitted).toEqual([
        { name: "Jules Fan", email: "newfan@example.test", password: "valid-passphrase" },
        { name: "Jules Fan", email: "different@example.test", password: "valid-passphrase" }
    ]);
    expect(errors).toEqual([]);
});

test("a stalled signup times out and makes the form usable again", async ({ page }) => {
    const pending = Promise.withResolvers();
    const submitted = Promise.withResolvers();
    await mockMatch(page, { replies: { "POST /api/auth/signup": async route => {
        submitted.resolve();
        await pending.promise;
        await route.abort().catch(() => {});
    } } });
    await page.clock.install();
    await page.goto("/signup");
    await page.getByLabel("Display name").fill("Jules Fan");
    await page.getByLabel("Email").fill("newfan@example.test");
    await page.getByLabel("Password", { exact: true }).fill("valid-passphrase");
    try {
        await page.getByRole("button", { name: "Create account" }).click();
        await submitted.promise;
        await page.clock.fastForward(30_000);
        await expect(page.getByRole("alert")).toContainText("request timed out");
        await expect(page.getByRole("button", { name: "Create account" })).toBeEnabled();
    } finally {
        pending.resolve();
    }
});

test("predictions use the observed cycle and reflect conflicts, locking and settlement", async ({ page }) => {
    let prediction;
    let posts = 0;
    const sockets = await mockMatch(page, { signedIn: true, replies: {
        "POST /api/matches/demo/predictions": route => {
            expect(route.request().headers().authorization).toBe("Bearer test-bearer");
            expect(route.request().postDataJSON()).toEqual({ innings: 2, over: 1, cycleId: 12, bucket: "6-10" });
            if (++posts === 1) return route.fulfill({ status: 409, json: { message: "Match cycle has changed" } });
            prediction = { id: 1, cycle_id: 12, innings: 2, over_number: 1, status: "pending", bucket: "6-10" };
            return route.fulfill({ status: 201, json: { prediction } });
        },
        "GET /api/matches/demo/predictions": route => route.fulfill({ json: { cycleId: 12, predictions: prediction ? [prediction] : [] } })
    } });
    await page.goto("/");
    const panel = page.getByRole("region", { name: "Over predictions" });
    await expect(page.getByLabel("Connection Live")).toBeVisible();
    await panel.getByRole("button", { name: "6–10 runs" }).click();
    await panel.getByRole("button", { name: "Submit prediction" }).click();
    await expect(panel.getByRole("alert")).toContainText("Match cycle has changed");
    await panel.getByRole("button", { name: "Submit prediction" }).click();
    await expect(panel).toContainText("Prediction submitted.");
    send(sockets[0], ball(21, { over_number: 1, ball_in_over: 1, is_legal: false, runs_batter: 0, runs_extras: 1, extra_type: "wide" }));
    await expect(panel).toContainText("Locked · awaiting settlement");
    await expect(panel.getByRole("button", { name: "6–10 runs" })).toBeDisabled();
    prediction = { ...prediction, status: "settled", actual_runs: 8, points: 10 };
    send(sockets[0], ball(22, { over_number: 1, ball_in_over: 6 }));
    await expect(panel).toContainText("8 actual · 10 pts");
});

test("leaderboard accepts live rankings, ignores an older cycle and highlights the signed-in fan", async ({ page }) => {
    const sockets = await mockMatch(page, { signedIn: true });
    await page.goto("/");
    await expect(page.getByLabel("Connection Live")).toBeVisible();
    send(sockets[0], { type: "leaderboard", matchId: "demo", cycleId: 12, leaderboard: [ranking] });
    send(sockets[0], { type: "leaderboard", matchId: "demo", cycleId: 11, leaderboard: [{ ...ranking, userName: "Old Fan" }] });
    const panel = page.getByRole("region", { name: "Leaderboard" });
    await expect(panel.getByRole("row", { name: /Jules Fan You/ })).toContainText("10");
    await expect(panel.getByText("Old Fan")).toHaveCount(0);
    await panel.getByRole("button", { name: "All time" }).click();
    await expect(panel.getByRole("row", { name: /Jules Fan You/ })).toContainText("42");
});

test("chat merges pages and live events and keeps unsent text after moderation and quota errors", async ({ page }) => {
    let sockets;
    sockets = await mockMatch(page, { signedIn: true, replies: {
        "GET /api/matches/demo/chat": (route, params) => route.fulfill({ json: params.has("before")
            ? { messages: [chat(1, "Earlier message")], nextBefore: null }
            : { messages: [chat(2)], nextBefore: 2 } }),
        "POST /api/matches/demo/chat": route => {
            const { text } = route.request().postDataJSON();
            if (text === "Flag me") return route.fulfill({ status: 422, json: { message: "Your message violates the chat guidelines." } });
            if (text === "Too quick") return route.fulfill({ status: 429, headers: { "Retry-After": "6" }, json: { message: "Slow down" } });
            if (text === "Provider down") return route.fulfill({ status: 503, json: { message: "Offline" } });
            const message = chat(3, text);
            send(sockets[0], { type: "chat", matchId: "demo", message });
            return route.fulfill({ status: 201, json: { matchId: "demo", message } });
        }
    } });
    await page.goto("/");
    await expect(page.getByLabel("Connection Live")).toBeVisible();
    const panel = page.getByRole("region", { name: "Fan chat" });
    await panel.getByRole("button", { name: "Load older messages" }).click();
    await expect(panel.getByText("Earlier message")).toBeVisible();
    send(sockets[0], { type: "chat", matchId: "demo", message: chat(2) });
    await expect(panel.getByText("Great over!", { exact: true })).toHaveCount(1);

    const field = panel.getByLabel("Your chat message");
    for (const [text, result] of [["Flag me", "violates"], ["Too quick", "6 seconds"], ["Provider down", "temporarily unavailable"]]) {
        await field.fill(text);
        await panel.getByRole("button", { name: "Send", exact: true }).click();
        await expect(panel.getByRole("alert")).toContainText(result);
        await expect(field).toHaveValue(text);
        await expect(panel.getByLabel("Chat messages").getByText(text, { exact: true })).toHaveCount(0);
    }
    await field.fill("<b>Safe text</b>");
    await panel.getByRole("button", { name: "Send", exact: true }).click();
    await expect(panel.getByText("<b>Safe text</b>", { exact: true })).toHaveCount(1);
    await expect(field).toHaveValue("");
});

test("Ask displays grounded answers, a refusal and provider failure", async ({ page }) => {
    await mockMatch(page, { signedIn: true, replies: { "POST /api/matches/demo/ask": route => {
        const { question } = route.request().postDataJSON();
        if (question === "Provider down") return route.fulfill({ status: 503, json: { message: "Offline" } });
        return route.fulfill({ json: { answer: question === "What is the run rate?"
            ? "The current run rate is 14.00 runs per over." : "I can only answer questions about this match." } });
    } } });
    await page.goto("/");
    const panel = page.getByRole("region", { name: "Ask the Match" });
    await panel.getByRole("button", { name: "What is the run rate?" }).click();
    await panel.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(panel.getByText("The current run rate is 14.00 runs per over.")).toBeVisible();
    await panel.getByLabel("Question about the match").fill("Who won the football league?");
    await panel.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(panel.getByText("I can only answer questions about this match.")).toBeVisible();
    await panel.getByLabel("Question about the match").fill("Provider down");
    await panel.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(panel.getByRole("alert")).toContainText("temporarily unavailable");
});

test("admin simulation uses the bearer token and updates the admin score via the socket", async ({ page }) => {
    const gate = Promise.withResolvers();
    let calls = 0;
    let sockets;
    sockets = await mockMatch(page, { signedIn: true, account: { ...user, role: "admin" }, replies: {
        "POST /api/matches/demo/simulate": async route => {
            calls++;
            expect(route.request().headers().authorization).toBe("Bearer test-bearer");
            if (calls === 2) return route.fulfill({ status: 500, json: { message: "Failed to simulate ball" } });
            await gate.promise;
            send(sockets.at(-1), ball(21, { runs_batter: 4 }));
            return route.fulfill({ status: 201, json: { ball: ball(21, { runs_batter: 4 }) } });
        }
    } });
    await page.goto("/");
    await page.getByRole("link", { name: "Admin", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Admin dashboard" })).toBeVisible();
    await expect(page.getByLabel("Connection Live")).toBeVisible();
    await page.getByRole("button", { name: "Simulate next ball" }).click();
    await expect(page.getByRole("button", { name: "Simulating…" })).toBeDisabled();
    gate.resolve();
    await expect(page.getByText("Delivery #21 committed and visible live.")).toBeVisible();
    await expect(page.getByTestId("live-score")).toHaveText("11/0");
    await page.getByRole("button", { name: "Simulate next ball" }).click();
    await expect(page.getByRole("alert")).toContainText("Failed to simulate ball");
    expect(calls).toBe(2);
});

test("360px layout has a prominent score and usable bottom navigation without overflow", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await mockMatch(page);
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Match sections" });
    await expect(page.getByTestId("live-score")).toBeInViewport();
    await expect(nav).toBeInViewport();
    for (const [label, title] of [["Predict", "Over predictions"], ["Ranks", "Leaderboard"], ["Chat", "Fan chat"], ["Ask", "Ask the Match"]]) {
        await nav.getByRole("link", { name: label, exact: true }).click();
        await expect(page.getByRole("heading", { name: title })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    }
    await nav.getByRole("link", { name: "Match", exact: true }).click();
    await expect(page.getByTestId("live-score")).toBeInViewport();
});

test("a failed initial snapshot shows a retry and browser offline mode preserves the current score", async ({ page }) => {
    let unavailable = true;
    const sockets = await mockMatch(page, { replies: {
        "GET /api/matches/demo/snapshot": route => unavailable
            ? route.fulfill({ status: 503, json: { message: "The match service is temporarily unavailable." } })
            : route.fulfill({ json: snapshot })
    } });
    await page.goto("/");
    await expect(page.getByRole("alert")).toContainText("temporarily unavailable");
    await expect(page.getByTestId("live-score")).toHaveCount(0);
    unavailable = false;
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByLabel("Connection Live")).toBeVisible();
    await page.evaluate(() => {
        Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
        window.dispatchEvent(new Event("offline"));
    });
    await expect(page.getByLabel("Connection Offline")).toBeVisible();
    await expect(page.getByTestId("live-score")).toHaveText("7/0");
    await page.evaluate(() => {
        Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
        window.dispatchEvent(new Event("online"));
    });
    await expect(page.getByLabel("Connection Live")).toBeVisible();
    expect(sockets).toHaveLength(2);
    expect(new URL(sockets[1].url()).searchParams.get("since")).toBe("20");
});
