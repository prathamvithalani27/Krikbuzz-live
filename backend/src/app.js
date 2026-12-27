import { createServer } from "node:http";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import authRoutes from "./routes/auth.routes.js";
import { createFanRoutes } from "./routes/fan.routes.js";
import matchRoutes from "./routes/match.routes.js";
import { createAiService } from "./services/ai.service.js";
import { startCommentary } from "./services/commentary.service.js";
import { attachWebSockets } from "./websocket.js";

const frontendDirectory = fileURLToPath(new URL("../../frontend/dist/", import.meta.url));

export function createHttpServer({ ai = createAiService(), now } = {}) {
    const app = express();
    const fanRoutes = createFanRoutes(ai, now);
    app.use(express.json());
    app.use("/api/auth", authRoutes);
    app.use("/api/matches", matchRoutes);
    app.use("/api/matches", fanRoutes.router);

    app.get("/api/health", (req, res) => {
        res.json({ status: "ok" });
    });

    app.use("/api", (req, res) => {
        res.status(404).json({ message: "API route not found" });
    });

    app.use("/api", (error, req, res, next) => {
        if (res.headersSent) return next(error);
        if (error.status === 400) return res.status(400).json({ message: "Invalid request" });
        if (error.status === 413) return res.status(413).json({ message: "Request body is too large" });
        console.error("Unhandled API error", error.code ?? "unknown");
        return res.status(500).json({ message: "Internal server error" });
    });

    const frontendIndex = path.join(frontendDirectory, "index.html");
    if (existsSync(frontendIndex)) {
        app.use(express.static(frontendDirectory, { index: false }));
        app.get(/^(?!\/(?:api|ws)(?:\/|$)).*$/, (req, res, next) => {
            if (path.extname(req.path) || !req.accepts("html")) return next();
            return res.sendFile(frontendIndex);
        });
    }

    const server = createServer(app);
    const stopWebSockets = attachWebSockets(server);
    let stopCommentary;
    let shutdown;
    function stopBackgroundWork() {
        fanRoutes.close();
        stopCommentary?.();
    }
    server.once("close", stopBackgroundWork);
    if (ai.enabled) {
        server.once("listening", () => { stopCommentary = startCommentary(ai); });
    }
    server.shutdown = () => {
        if (!shutdown) {
            stopBackgroundWork();
            stopWebSockets();
            shutdown = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        return shutdown;
    };
    return server;
}
