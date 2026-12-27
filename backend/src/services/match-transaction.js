import pool from "../config/db.js";

export async function withTransaction(work, { readOnly = false } = {}) {
    const client = await pool.connect();
    let rollbackError;

    try {
        await client.query(readOnly
            ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
            : "BEGIN ISOLATION LEVEL READ COMMITTED");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch (failure) {
            rollbackError = failure;
        }
        throw error;
    } finally {
        client.release(rollbackError);
    }
}

export function withLockedMatch(matchId, work) {
    return withTransaction(async client => {
        const { rows: [match] } = await client.query("SELECT * FROM matches WHERE id = $1 FOR UPDATE", [matchId]);
        return work(client, match);
    });
}
