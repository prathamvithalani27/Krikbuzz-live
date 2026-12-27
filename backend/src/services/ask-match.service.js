import { AiRequestError } from "./ai.service.js";
import { describeDelivery } from "./commentary.service.js";
import { getLeaderboard } from "./leaderboard.service.js";
import { withTransaction } from "./match-transaction.js";
import { getScorecard } from "./scorecard.service.js";

function readSnapshot(matchId) {
    return withTransaction(async client => {
        const scorecard = await getScorecard(matchId, client);
        if (!scorecard) return null;

        const { rows: balls } = await client.query(
            `SELECT seq, batter, bowler, runs_batter, runs_extras, extra_type, is_wicket, dismissed_player
             FROM balls WHERE match_id = $1 AND cycle_id = $2 ORDER BY seq`,
            [matchId, scorecard.cycleId]
        );
        const { leaderboard } = await getLeaderboard(matchId, "cycle", client);
        return { scorecard, balls, leaderboard };
    }, { readOnly: true });
}

function topBatter(balls) {
    const runsByBatter = new Map();
    for (const { batter, runs_batter } of balls) {
        runsByBatter.set(batter, (runsByBatter.get(batter) ?? 0) + runs_batter);
    }
    const ranked = [...runsByBatter].sort((a, b) => b[1] - a[1]);
    if (ranked.length === 0) return null;

    const topRuns = ranked[0][1];
    const leaders = ranked.filter(([, runs]) => runs === topRuns).map(([name]) => name.slice(0, 80));
    if (leaders.length === 1) return `${leaders[0]} leads with ${topRuns} batter runs.`;
    return `${leaders.slice(0, 5).join(", ")}${leaders.length > 5 ? " and others" : ""} are tied on ${topRuns} batter runs.`;
}

function compareTeams(teamA, teamB, innings) {
    const [first, second] = innings;
    if (!first || !second) return null;
    if (first.runs === second.runs) return `${teamA} and ${teamB} have both scored ${first.runs} runs.`;

    return first.runs > second.runs
        ? `${teamA} has scored more runs so far (${first.runs} to ${second.runs}).`
        : `${teamB} has scored more runs so far (${second.runs} to ${first.runs}).`;
}

function buildContext({ scorecard, balls, leaderboard }) {
    const { matchId, cycleId, innings } = scorecard;
    // The demo script bats team A first and team B second.
    const teams = matchId === "demo" ? [scorecard.teamA?.slice(0, 80), scorecard.teamB?.slice(0, 80)] : [];
    const current = innings.at(-1);
    const last = balls.at(-1);
    const wides = balls.filter(ball => ball.extra_type === "wide").length;
    const fours = balls.filter(ball => ball.runs_batter === 4).length;
    const sixes = balls.filter(ball => ball.runs_batter === 6).length;
    const wickets = innings.reduce((total, item) => total + item.wickets, 0);

    return {
        matchId, cycleId, latestSeq: last?.seq ?? null,
        facts: {
            score: innings.length ? innings.map(item => {
                const team = teams[item.innings - 1] ?? `Innings ${item.innings}`;
                return `${team} ${item.runs}/${item.wickets} after ${item.overs} overs.`;
            }).join(" ") : "No deliveries have been recorded in this cycle.",
            wickets: `Wickets fallen in this cycle: ${wickets}.`,
            runRate: current?.legalBalls ? `The current run rate is ${current.runRate.toFixed(2)} runs per over.` : null,
            wides: `Wide deliveries in this cycle: ${wides}.`,
            leadingBatter: topBatter(balls),
            boundaries: `Recorded batting fours and sixes in this cycle: ${fours + sixes} (${fours} fours, ${sixes} sixes).`,
            previousDelivery: last ? `Delivery ${last.seq}: ${describeDelivery(last)}` : null,
            leaderboard: leaderboard.length ? `Current leaderboard (up to five): ${leaderboard.slice(0, 5)
                .map(entry => `#${entry.rank} ${entry.userName.slice(0, 80)} (${entry.totalPoints} points)`).join(", ")}.`
                : "There are no settled predictions in this cycle.",
            teamComparison: teams.length === 2 && teams.every(Boolean) ? compareTeams(...teams, innings) : null
        }
    };
}

export async function askMatch(matchId, question, ai) {
    const snapshot = await readSnapshot(matchId);
    if (!snapshot) return null;

    const context = buildContext(snapshot);
    const providerContext = {
        ...context,
        facts: { ...context.facts, leaderboard: "Current-cycle leaderboard standings are available to summarize." }
    };
    let selection;
    try {
        selection = await ai.selectMatchFacts(question, providerContext);
    } catch (error) {
        if (error instanceof AiRequestError) throw error;
        throw new AiRequestError("provider_error");
    }
    if (selection?.disposition === "unrelated") return "I can only answer questions about this match.";
    const unavailable = "That information is unavailable in the stored data for this match.";
    if (selection?.disposition === "unavailable") return unavailable;
    if (selection?.disposition !== "answer" || !Array.isArray(selection.facts)) {
        throw new AiRequestError("invalid_fact_selection");
    }

    // Only return server-calculated facts, never text supplied by the model.
    const answers = [...new Set(selection.facts)].slice(0, 4)
        .filter(key => typeof key === "string" && Object.hasOwn(context.facts, key))
        .map(key => context.facts[key]).filter(Boolean);
    return answers.length ? answers.join(" ") : unavailable;
}
