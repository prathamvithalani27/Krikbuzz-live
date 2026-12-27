import { EventEmitter } from "node:events";
import pool from "../config/db.js";
import { withLockedMatch } from "./match-transaction.js";
import { settleOver } from "./prediction.service.js";

export const ballEvents = new EventEmitter();

export async function getBallsSince(matchId, since, { through = null, limit = null } = {}) {
    const { rows } = await pool.query(
        `SELECT * FROM balls
         WHERE match_id = $1 AND seq > $2 AND seq <= COALESCE($3, seq)
         ORDER BY seq ASC
         LIMIT $4`,
        [matchId, since, through, limit]
    );

    return rows;
}

export const recordBall = async (
    matchId,
    delivery,
    startNewCycle = false
) => {
    const { ball, overCompleted } = await withLockedMatch(matchId, async (client, match) => {
        if (!match) {
            throw new Error("Match not found");
        }

        const nextSeq = match.last_seq + 1;
        const cycleId = match.cycle_id + (startNewCycle ? 1 : 0);

        // Store the new delivery
        const ballResult = await client.query(
            `INSERT INTO balls (
                match_id, cycle_id, seq,
                innings, over_number, ball_in_over,
                batter, bowler, runs_batter, runs_extras,
                extra_type, is_legal, is_wicket,
                wicket_type, dismissed_player
            )
            VALUES (
                $1, $2, $3, $4, $5,
                $6, $7, $8, $9, $10,
                $11, $12, $13, $14, $15
            )
            RETURNING *`,
            [
                matchId,
                cycleId,
                nextSeq,
                delivery.innings,
                delivery.over_number,
                delivery.ball_in_over,
                delivery.batter,
                delivery.bowler,
                delivery.runs_batter,
                delivery.runs_extras,
                delivery.extra_type ?? null,
                delivery.is_legal,
                delivery.is_wicket,
                delivery.wicket_type ?? null,
                delivery.dismissed_player ?? null
            ]
        );

        // Update match state
        await client.query(
            `UPDATE matches
             SET last_seq = $1, cycle_id = $2
             WHERE id = $3`,
            [nextSeq, cycleId, matchId]
        );

        const ball = ballResult.rows[0];
        const overCompleted = ball.is_legal ? await settleOver(client, ball) : false;

        return { ball, overCompleted };
    });

    // Both simulator entry points go through this writer and share its ordering.
    try {
        ballEvents.emit("committed", ball, overCompleted || startNewCycle);
    } catch (error) {
        console.error("Failed to publish committed delivery:", error.message);
    }

    return ball;
};
