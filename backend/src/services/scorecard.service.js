import pool from "../config/db.js";
import { withTransaction } from "./match-transaction.js";

async function readScorecard(matchId, db) {
    // The match and its deliveries come from the same PostgreSQL snapshot.
    const { rows } = await db.query(
        `SELECT m.id, m.title, m.team_a, m.team_b, m.status, m.cycle_id, m.last_seq,
                b.innings, b.over_number, b.runs_batter, b.runs_extras, b.is_legal, b.is_wicket
         FROM matches m
         LEFT JOIN balls b ON b.match_id = m.id AND b.cycle_id = m.cycle_id
         WHERE m.id = $1
         ORDER BY b.innings`,
        [matchId]
    );

    const match = rows[0];
    if (!match) return null;

    const innings = new Map();
    const startedOvers = new Set();
    for (const ball of rows) {
        if (ball.innings === null) continue;
        startedOvers.add(`${ball.innings}:${ball.over_number}`);

        if (!innings.has(ball.innings)) {
            innings.set(ball.innings, {
                innings: ball.innings,
                runs: 0,
                extras: 0,
                wickets: 0,
                legalBalls: 0
            });
        }

        const totals = innings.get(ball.innings);
        totals.runs += ball.runs_batter + ball.runs_extras;
        totals.extras += ball.runs_extras;
        if (ball.is_wicket) totals.wickets++;
        if (ball.is_legal) totals.legalBalls++;
    }

    const scorecard = {
        matchId: match.id,
        title: match.title,
        teamA: match.team_a,
        teamB: match.team_b,
        status: match.status,
        cycleId: match.cycle_id,
        innings: Array.from(innings.values(), totals => {
            const { runs, legalBalls } = totals;

            return {
                ...totals,
                overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`,
                runRate: legalBalls === 0 ? 0 : Number((runs * 6 / legalBalls).toFixed(2))
            };
        })
    };

    return { scorecard, lastSeq: match.last_seq, startedOvers: [...startedOvers] };
}

export async function getScorecard(matchId, db = pool) {
    return (await readScorecard(matchId, db))?.scorecard ?? null;
}

export function getMatchSnapshot(matchId) {
    // Use one snapshot for the score, recent deliveries, and WebSocket cursor.
    return withTransaction(async client => {
        const snapshot = await readScorecard(matchId, client);
        if (snapshot) {
            const { rows } = await client.query(
                `SELECT * FROM balls WHERE match_id = $1 AND cycle_id = $2
                 ORDER BY seq DESC LIMIT 60`,
                [matchId, snapshot.scorecard.cycleId]
            );
            snapshot.balls = rows.reverse();
        }
        return snapshot;
    }, { readOnly: true });
}
