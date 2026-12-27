import { Activity, ArrowDownRight, CircleDot, Radio } from "lucide-react";
import { deliveryOutcome, emptyInnings } from "../lib/matchState.js";
import { EmptyState, Panel } from "./ui.jsx";

function Outcome({ ball }) {
    const { text, kind, label } = deliveryOutcome(ball);
    return <span className={`outcome outcome-${kind}`} title={label} aria-label={label}>{text}</span>;
}

function ChaseStatus({ team, runs, target, ballsLeft }) {
    const needed = target - runs;
    if (needed <= 0) return <span>Target reached <strong>{target}</strong></span>;
    if (ballsLeft === 0) {
        const margin = needed - 1;
        return <span><strong>{margin === 0 ? "Scores level" : `${team} wins by ${margin} ${margin === 1 ? "run" : "runs"}`}</strong></span>;
    }
    return <span><strong>{needed}</strong> needed off <strong>{ballsLeft}</strong> {ballsLeft === 1 ? "ball" : "balls"} · Target {target}</span>;
}

export function Scorecard({ scorecard, balls }) {
    const current = scorecard.innings.at(-1) ?? emptyInnings();
    const first = scorecard.innings.find(entry => entry.innings === 1);
    const battingTeam = current.innings === 2 ? scorecard.teamB : scorecard.teamA;
    const latest = balls.at(-1);
    const chasing = current.innings === 2 && first;
    const target = chasing ? first.runs + 1 : null;
    const ballsLeft = Math.max(0, 12 - current.legalBalls);
    const live = scorecard.status === "live";

    return <section className="scorecard" aria-label="Live scorecard">
        <div className="hero-art" aria-hidden="true" />
        <div className="score-inner">
            <header className="score-top">
                <span className={live ? "match-live" : "match-status"}><Radio size={15} aria-hidden="true" /> {live ? "LIVE SIMULATION" : scorecard.status}</span>
                <span className="cycle-tag">Cycle {scorecard.cycleId}</span>
            </header>
            <h2 className="team-match">{scorecard.teamA} <span>vs</span> {scorecard.teamB}</h2>
            <div className="batting-label"><span />{battingTeam} batting <span className="label-divider" /> {current.innings === 2 ? "2nd" : "1st"} innings</div>
            <div className="score-value" data-testid="live-score" aria-label={`${current.runs} runs for ${current.wickets} wickets`}>
                {current.runs}<span className="score-slash">/</span><span className="score-wickets">{current.wickets}</span>
            </div>
            <div className="score-stats">
                <div><span>Overs</span><strong>{current.overs}<small> / 2</small></strong></div>
                <div><span>Run rate</span><strong>{current.runRate.toFixed(2)}</strong></div>
                <div><span>Extras</span><strong>{current.extras}</strong></div>
            </div>
        </div>
        {chasing && <div className="chase-row">
            <span><ArrowDownRight size={15} aria-hidden="true" /> {scorecard.teamA} {first.runs}/{first.wickets} <span className="muted">({first.overs} ov)</span></span>
            <ChaseStatus team={scorecard.teamA} runs={current.runs} target={target} ballsLeft={ballsLeft} />
        </div>}
        {latest && <div className="current-players">
            <span><CircleDot size={15} aria-hidden="true" /> <span className="muted">Batter</span> <strong>{latest.batter}</strong></span>
            <span><Activity size={15} aria-hidden="true" /> <span className="muted">Bowler</span> <strong>{latest.bowler}</strong></span>
        </div>}
    </section>;
}

export function RecentDeliveries({ balls }) {
    return <section className="recent-strip" aria-label="Recent deliveries">
        <span>Recent balls</span>
        {balls.length ? <div className="recent-outcomes">
            {balls.slice(-6).map(ball => <Outcome ball={ball} key={ball.seq} />)}
        </div> : <span className="muted">Waiting for the first delivery</span>}
    </section>;
}

export function BallFeed({ balls }) {
    return <Panel id="commentary" title="Ball-by-ball" icon={Activity}
        action={balls.length > 0 && <span className="panel-meta">Latest first</span>}>
        {balls.length === 0 ? <EmptyState icon={CircleDot} title="The innings is about to start">Deliveries will appear here as they happen.</EmptyState>
            : <ol className="feed-list">
                {balls.slice(-18).reverse().map(ball => {
                    const fallback = ball.commentary?.startsWith("Fallback:");
                    const extra = ball.extra_type?.replaceAll("_", " ");
                    return <li className="feed-row" key={ball.seq} data-testid={`delivery-${ball.seq}`}>
                        <span className="feed-over" title={`Innings ${ball.innings}`}>{ball.over_number}.{ball.ball_in_over}</span>
                        <Outcome ball={ball} />
                        <div className="min-w-0">
                            <div className="feed-players"><strong>{ball.bowler}</strong> <span>to</span> <strong>{ball.batter}</strong></div>
                            {ball.commentary && <p className="feed-commentary">
                                {fallback ? ball.commentary.slice("Fallback:".length).trim() : ball.commentary}
                            </p>}
                            <div className="feed-tags">
                                {ball.is_wicket && <span className="feed-tag wicket-tag">Wicket{ball.wicket_type ? ` · ${ball.wicket_type}` : ""}</span>}
                                {!ball.is_legal && <span className="feed-tag extra-tag">{extra ?? "Illegal delivery"}</span>}
                                {ball.commentary ? <span className="feed-tag">{fallback ? "Fallback" : "AI commentary"}</span>
                                    : <span className="feed-tag">{ball.runs_batter} batter runs{ball.runs_extras ? ` · ${ball.runs_extras} extras` : ""}</span>}
                            </div>
                        </div>
                        <span className="feed-seq">#{ball.seq}</span>
                    </li>;
                })}
            </ol>}
    </Panel>;
}
