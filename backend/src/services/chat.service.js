import pool from "../config/db.js";

function chatMessage(row) {
    return { id: row.id, userId: row.user_id, userName: row.name, text: row.text, createdAt: row.created_at };
}

export async function matchExists(matchId) {
    const { rows } = await pool.query("SELECT 1 FROM matches WHERE id = $1", [matchId]);
    return rows.length > 0;
}

export async function saveChatMessage(matchId, userId, text) {
    const { rows: [row] } = await pool.query(
        `WITH saved AS (
             INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3)
             RETURNING id, user_id, text, created_at
         )
         SELECT saved.*, u.name FROM saved JOIN users u ON u.id = saved.user_id`,
        [matchId, userId, text]
    );

    return chatMessage(row);
}

export async function getChatHistory(matchId, limit, before) {
    const { rows } = await pool.query(
        `SELECT c.id, c.user_id, c.text, c.created_at, u.name
         FROM matches m
         LEFT JOIN LATERAL (
             SELECT id, user_id, text, created_at FROM chat_messages
             WHERE match_id = m.id AND ($2::integer IS NULL OR (created_at, id) < (
                 SELECT created_at, id FROM chat_messages WHERE id = $2 AND match_id = m.id
             ))
             ORDER BY created_at DESC, id DESC LIMIT $3
         ) c ON true
         LEFT JOIN users u ON u.id = c.user_id
         WHERE m.id = $1
         ORDER BY c.created_at DESC, c.id DESC`,
        [matchId, before, limit + 1]
    );
    if (rows.length === 0) return null;

    const messages = rows.slice(0, limit).filter(row => row.id !== null).reverse().map(chatMessage);
    return { matchId, messages, nextBefore: rows.length > limit ? messages[0].id : null };
}
