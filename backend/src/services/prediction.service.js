import pool from "../config/db.js";
import { demoDeliveries } from "../data/demo.deliveries.js";
import { withLockedMatch } from "./match-transaction.js";
import { bucketForRuns, predictionBuckets, scorePrediction } from "./prediction-scoring.js";

export function submitPrediction(matchId, userId, { innings, over, bucket, cycleId }) {
    return withLockedMatch(matchId, async (client, match) => {
        if (!match) return { status: 404, message: "Match not found" };
        if (match.status !== "live" || match.id !== "demo") {
            return { status: 409, message: "Predictions are closed for this match" };
        }
        if (cycleId !== undefined && cycleId !== match.cycle_id) {
            return { status: 409, message: "Match cycle has changed" };
        }
        const configuredOver = demoDeliveries.some(ball => (
            ball.innings === innings && ball.over_number === over
        ));
        if (!configuredOver) return { status: 400, message: "Invalid innings or over" };

        const target = [match.id, match.cycle_id, innings, over];
        const { rows: existingBalls } = await client.query(
            `SELECT 1 FROM balls
             WHERE match_id = $1 AND cycle_id = $2 AND innings = $3 AND over_number = $4
             LIMIT 1`,
            target
        );
        if (existingBalls.length > 0) return { status: 409, message: "Over has already started" };

        const { rows: [prediction] } = await client.query(
            `INSERT INTO predictions (match_id, cycle_id, innings, over_number, user_id, bucket)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT ON CONSTRAINT predictions_one_per_over DO NOTHING
             RETURNING *`,
            [...target, userId, bucket]
        );
        if (!prediction) return { status: 409, message: "Prediction already submitted" };

        return { status: 201, prediction };
    });
}

export async function getPredictions(matchId, userId) {
    const { rows } = await pool.query(
        `SELECT m.cycle_id AS current_cycle, p.*
         FROM matches m
         LEFT JOIN predictions p ON p.match_id = m.id AND p.cycle_id = m.cycle_id
             AND p.user_id = $2
         WHERE m.id = $1
         ORDER BY p.innings, p.over_number`,
        [matchId, userId]
    );
    if (rows.length === 0) return null;

    return {
        matchId,
        cycleId: rows[0].current_cycle,
        predictions: rows.filter(row => row.id !== null).map(({ current_cycle, ...row }) => row)
    };
}

// Called inside the delivery transaction with the match row already locked.
export async function settleOver(client, ball) {
    const target = [ball.match_id, ball.cycle_id, ball.innings, ball.over_number];
    const { rows: [over] } = await client.query(
        `SELECT SUM(runs_batter + runs_extras)::integer AS runs,
                COUNT(*) FILTER (WHERE is_legal)::integer AS legal_balls
         FROM balls
         WHERE match_id = $1 AND cycle_id = $2 AND innings = $3 AND over_number = $4`,
        target
    );
    if (over.legal_balls !== 6) return false;

    const actualBucket = bucketForRuns(over.runs);
    const points = predictionBuckets.map(bucket => scorePrediction(bucket, actualBucket));

    await client.query(
        `UPDATE predictions AS p
         SET actual_runs = $5, actual_bucket = $6, points = scoring.points,
             status = 'settled', settled_at = now()
         FROM unnest($7::text[], $8::smallint[]) AS scoring(bucket, points)
         WHERE p.match_id = $1 AND p.cycle_id = $2 AND p.innings = $3 AND p.over_number = $4
             AND p.status = 'pending' AND p.bucket = scoring.bucket`,
        [...target, over.runs, actualBucket, predictionBuckets, points]
    );

    return true;
}
