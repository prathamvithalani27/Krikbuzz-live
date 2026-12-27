import express from "express";
import { authenticate } from "../middleware/auth.middleware.js";
import { createRateLimit } from "../middleware/rate-limit.middleware.js";
import { AiRequestError, logAiFailure } from "../services/ai.service.js";
import { askMatch } from "../services/ask-match.service.js";
import { getChatHistory, matchExists, saveChatMessage } from "../services/chat.service.js";
import { publishMatchUpdate } from "../services/match-updates.js";

function readText(value, maxLength) {
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (!text || text.includes("\0") || [...text].length > maxLength) return null;
    return text;
}

function positiveInteger(value, max) {
    if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
    const number = Number(value);
    return number >= 1 && number <= max ? number : null;
}

export function createFanRoutes(ai, now) {
    const router = express.Router();
    const chatLimit = createRateLimit({
        limit: 5, windowMs: 10_000, message: "You can send five chat messages per ten seconds. Try again shortly.", now
    });
    const askLimit = createRateLimit({
        limit: 5, windowMs: 60_000, message: "You can ask five match questions per minute. Try again shortly.", now
    });

    router.post("/:id/chat", authenticate, chatLimit.middleware, async (req, res) => {
        const text = readText(req.body?.text, 500);
        if (!text) return res.status(400).json({ message: "Enter a chat message of 1 to 500 characters." });

        const matchId = req.params.id;
        try {
            if (!await matchExists(matchId)) return res.status(404).json({ message: "Match not found" });

            try {
                const moderation = await ai.moderateChat(text);
                if (typeof moderation?.allowed !== "boolean") throw new AiRequestError("invalid_moderation_result");
                if (!moderation.allowed) {
                    return res.status(422).json({ message: "Your message violates the chat guidelines." });
                }
            } catch (error) {
                logAiFailure("Chat moderation", error);
                return res.status(503).json({ message: "Chat moderation is temporarily unavailable. Try again shortly." });
            }

            const message = await saveChatMessage(matchId, req.user.id, text);
            publishMatchUpdate({ type: "chat", matchId, message });
            return res.status(201).json({ matchId, message });
        } catch {
            return res.status(500).json({ message: "Failed to save chat message" });
        }
    });

    router.get("/:id/chat", async (req, res) => {
        const limit = req.query.limit === undefined ? 50 : positiveInteger(req.query.limit, 100);
        const before = req.query.before === undefined ? null : positiveInteger(req.query.before, 2_147_483_647);
        if (!limit || (req.query.before !== undefined && !before)) {
            return res.status(400).json({ message: "Invalid chat history limit or cursor" });
        }

        try {
            const history = await getChatHistory(req.params.id, limit, before);
            if (!history) return res.status(404).json({ message: "Match not found" });
            return res.json(history);
        } catch {
            return res.status(500).json({ message: "Failed to fetch chat history" });
        }
    });

    router.post("/:id/ask", authenticate, askLimit.middleware, async (req, res) => {
        const question = readText(req.body?.question, 300);
        if (!question) return res.status(400).json({ message: "Enter a question of 1 to 300 characters." });

        try {
            const answer = await askMatch(req.params.id, question, ai);
            if (answer === null) return res.status(404).json({ message: "Match not found" });
            return res.json({ answer });
        } catch (error) {
            if (!(error instanceof AiRequestError)) {
                return res.status(500).json({ message: "Failed to read match facts" });
            }
            logAiFailure("Ask the Match", error);
            return res.status(503).json({ message: "Ask the Match is temporarily unavailable. Try again shortly." });
        }
    });

    return { router, close: () => { chatLimit.close(); askLimit.close(); } };
}
