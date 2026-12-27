import express from "express";
import pool from "../config/db.js";
import { getBallsSince } from "../services/ball.service.js";
import { getLeaderboard } from "../services/leaderboard.service.js";
import { predictionBuckets } from "../services/prediction-scoring.js";
import { getPredictions, submitPrediction } from "../services/prediction.service.js";
import { getMatchSnapshot, getScorecard } from "../services/scorecard.service.js";
import { simulateNextBall } from "../services/simulator.service.js";
import {
    authenticate,
    requireAdmin,
    requireFan
} from "../middleware/auth.middleware.js";

const router = express.Router();

// Get all matches
router.get("/", async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT * FROM matches ORDER BY created_at DESC"
        );

        return res.status(200).json({
            matches: result.rows
        });

    } catch (error) {
        return res.status(500).json({
            message: "Failed to fetch matches"
        });
    }
});

// Get match deliveries
router.get("/:id/balls", async (req, res) => {
    try {
        const matchId = req.params.id;
        const since = Number(req.query.since ?? 0);
        const limit = Number(req.query.limit ?? 250);

        if (
            !Number.isSafeInteger(since) ||
            since < 0 ||
            since > 2147483647
        ) {
            return res.status(400).json({
                message: "Invalid sequence number"
            });
        }

        if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
            return res.status(400).json({ message: "Limit must be between 1 and 500" });
        }
        const rows = await getBallsSince(matchId, since, { limit: limit + 1 });
        const balls = rows.slice(0, limit);
        return res.status(200).json({ balls, nextSince: rows.length > limit ? balls.at(-1).seq : null });

    } catch (error) {
        return res.status(500).json({
            message: "Failed to fetch balls"
        });
    }
});

router.get("/:id/scorecard", async (req, res) => {
    try {
        const scorecard = await getScorecard(req.params.id);
        if (!scorecard) {
            return res.status(404).json({ message: "Match not found" });
        }

        return res.status(200).json({ scorecard });
    } catch (error) {
        return res.status(500).json({ message: "Failed to fetch scorecard" });
    }
});

router.get("/:id/snapshot", async (req, res) => {
    try {
        const snapshot = await getMatchSnapshot(req.params.id);
        if (!snapshot) return res.status(404).json({ message: "Match not found" });
        return res.json(snapshot);
    } catch {
        return res.status(500).json({ message: "Failed to load the live match" });
    }
});

router.post("/:id/predictions", authenticate, requireFan, async (req, res) => {
    const { innings, over, bucket, cycleId } = req.body ?? {};

    if (!Number.isInteger(innings) || innings < 1 || !Number.isInteger(over) || over < 0) {
        return res.status(400).json({ message: "Invalid innings or over" });
    }
    if (!predictionBuckets.includes(bucket)) {
        return res.status(400).json({ message: "Invalid prediction bucket" });
    }
    if (cycleId !== undefined && (!Number.isSafeInteger(cycleId) || cycleId < 1)) {
        return res.status(400).json({ message: "Invalid cycle ID" });
    }

    try {
        const { status, ...body } = await submitPrediction(req.params.id, req.user.id, {
            innings, over, bucket, cycleId
        });
        return res.status(status).json(body);
    } catch (error) {
        return res.status(500).json({ message: "Failed to submit prediction" });
    }
});

router.get("/:id/predictions", authenticate, async (req, res) => {
    try {
        const result = await getPredictions(req.params.id, req.user.id);
        if (!result) return res.status(404).json({ message: "Match not found" });

        return res.status(200).json(result);
    } catch (error) {
        return res.status(500).json({ message: "Failed to fetch predictions" });
    }
});

router.get("/:id/leaderboard", async (req, res) => {
    const scope = req.query.scope ?? "cycle";
    if (scope !== "cycle" && scope !== "all") {
        return res.status(400).json({ message: "Invalid leaderboard scope" });
    }

    try {
        const result = await getLeaderboard(req.params.id, scope);
        if (!result) return res.status(404).json({ message: "Match not found" });

        return res.status(200).json(result);
    } catch (error) {
        return res.status(500).json({ message: "Failed to fetch leaderboard" });
    }
});

// Simulate next ball - Admin only
router.post("/:id/simulate",
    authenticate,
    requireAdmin,
    async (req, res) => {
        try {
            if (req.params.id !== "demo") {
                return res.status(404).json({
                    message: "Match not found"
                });
            }

            const ball = await simulateNextBall();

            return res.status(201).json({ ball });

        } catch (error) {
            if (error.code === "SIMULATION_BUSY") {
                return res.status(503).json({ message: "Simulation is busy. Try again shortly." });
            }
            console.error("Simulation request failed", error.code ?? "unknown");

            return res.status(500).json({
                message: "Failed to simulate ball"
            });
        }
    }
);

export default router;
