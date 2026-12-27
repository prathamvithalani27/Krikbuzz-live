import pool from "../config/db.js";

export async function getLeaderboard(matchId, scope = "cycle", db = pool) {
    const allCycles = scope === "all";
    const { rows } = await db.query(
        `SELECT m.cycle_id, u.id AS user_id, u.name AS user_name,
                SUM(p.points)::integer AS total_points,
                COUNT(p.id)::integer AS settled_predictions,
                COUNT(*) FILTER (WHERE p.bucket = p.actual_bucket)::integer AS exact_predictions
         FROM matches m
         LEFT JOIN predictions p ON p.match_id = m.id AND p.status = 'settled'
             AND ($2::boolean OR p.cycle_id = m.cycle_id)
         LEFT JOIN users u ON u.id = p.user_id
         WHERE m.id = $1
         GROUP BY m.cycle_id, u.id, u.name
         ORDER BY total_points DESC, exact_predictions DESC, u.id ASC`,
        [matchId, allCycles]
    );
    if (rows.length === 0) return null;

    return {
        matchId,
        ...(allCycles ? { scope: "all" } : { cycleId: rows[0].cycle_id }),
        leaderboard: rows.filter(row => row.user_id !== null).map((row, index) => ({
            rank: index + 1,
            userId: row.user_id,
            userName: row.user_name,
            totalPoints: row.total_points,
            settledPredictions: row.settled_predictions,
            exactPredictions: row.exact_predictions
        }))
    };
}
