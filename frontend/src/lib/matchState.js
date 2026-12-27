export const FEED_LIMIT = 60;
export const CHAT_LIMIT = 300;

export function emptyInnings(innings = 1) {
    return { innings, runs: 0, wickets: 0, legalBalls: 0, extras: 0, overs: "0.0", runRate: 0 };
}

export function updateInnings(previous, ball) {
    const legalBalls = previous.legalBalls + Number(ball.is_legal === true);
    const runs = previous.runs + ball.runs_batter + ball.runs_extras;
    return {
        innings: ball.innings, runs, legalBalls,
        wickets: previous.wickets + Number(ball.is_wicket === true),
        extras: previous.extras + ball.runs_extras,
        overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`,
        runRate: legalBalls ? Number((runs * 6 / legalBalls).toFixed(2)) : 0
    };
}

export const initialMatch = { scorecard: null, balls: [], lastSeq: 0, startedOvers: [], settlements: 0,
    leaderboard: null, chat: [] };

const settledCount = board => board.leaderboard.reduce((sum, entry) => sum + entry.settledPredictions, 0);

function updateBoard(state, board) {
    const old = state.leaderboard;
    if (board.cycleId < (state.scorecard?.cycleId ?? 0) || (old && (
        board.cycleId < old.cycleId || (board.cycleId === old.cycleId && settledCount(board) < settledCount(old))
    ))) return state;
    return { ...state, leaderboard: board };
}

export function matchReducer(state, action) {
    if (action.type === "snapshot") {
        const snapshot = action.data;
        return { ...state, ...snapshot, balls: snapshot.balls.slice(-FEED_LIMIT) };
    }
    if (action.type === "ball") {
        const ball = action.ball;
        if (!state.scorecard || ball.seq <= state.lastSeq || ball.cycle_id < state.scorecard.cycleId) return state;
        const freshCycle = ball.cycle_id > state.scorecard.cycleId;
        const innings = freshCycle ? [] : [...state.scorecard.innings];
        const index = innings.findIndex(entry => entry.innings === ball.innings);
        innings[index === -1 ? innings.length : index] = updateInnings(innings[index] ?? emptyInnings(), ball);
        const over = `${ball.innings}:${ball.over_number}`;
        const started = freshCycle ? [] : state.startedOvers;
        return {
            ...state, lastSeq: ball.seq,
            scorecard: { ...state.scorecard, cycleId: ball.cycle_id, innings },
            balls: [...(freshCycle ? [] : state.balls), ball].slice(-FEED_LIMIT),
            startedOvers: started.includes(over) ? started : [...started, over],
            settlements: state.settlements + Number(ball.is_legal && ball.ball_in_over === 6)
        };
    }
    if (action.type === "commentary") {
        return { ...state, balls: state.balls.map(ball => ball.seq === action.seq ? { ...ball, commentary: action.text } : ball) };
    }
    if (action.type === "persistedCommentary") {
        const saved = new Map(action.balls.filter(ball => ball.commentary).map(ball => [ball.seq, ball.commentary]));
        return { ...state, balls: state.balls.map(ball => saved.has(ball.seq) && !ball.commentary
            ? { ...ball, commentary: saved.get(ball.seq) } : ball) };
    }
    if (action.type === "leaderboard") return updateBoard(state, action.data);
    if (action.type === "chat") {
        const messages = new Map(state.chat.map(message => [message.id, message]));
        for (const message of action.messages) messages.set(message.id, message);
        return { ...state, chat: [...messages.values()].sort((a, b) =>
            new Date(a.createdAt) - new Date(b.createdAt) || a.id - b.id
        ).slice(-CHAT_LIMIT) };
    }
    return state;
}

export function deliveryOutcome(ball) {
    if (ball.is_wicket) return { text: "W", kind: "wicket", label: "Wicket" };
    if (!ball.is_legal) {
        const extra = ball.extra_type === "wide" ? "Wd" : ["no-ball", "no_ball", "noball"].includes(ball.extra_type) ? "Nb" : "Ex";
        return { text: extra, kind: "extra", label: `${ball.extra_type ?? "Extra"} · ${ball.runs_extras} extra runs` };
    }
    const total = ball.runs_batter + ball.runs_extras;
    return { text: String(total), kind: [4, 6].includes(ball.runs_batter) ? "boundary" : "runs", label: `${total} ${total === 1 ? "run" : "runs"}` };
}
