import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { AskMatch } from "../components/AskMatch.jsx";
import { FanChat } from "../components/FanChat.jsx";
import { dashboardView } from "../components/Layout.jsx";
import { Leaderboard } from "../components/Leaderboard.jsx";
import { Predictions } from "../components/Predictions.jsx";
import { BallFeed, RecentDeliveries, Scorecard } from "../components/Scorecard.jsx";
import { ConnectionBadge, Notice, Skeleton } from "../components/ui.jsx";
import { useLiveMatch } from "../hooks/useLiveMatch.js";

const matchId = "demo";

export function MatchPage() {
    const { match, dispatch, status, revision, error, retry } = useLiveMatch(matchId);
    const { hash } = useLocation();
    const view = dashboardView(hash);
    const cycle = match.scorecard?.cycleId;

    useEffect(() => {
        if (view === "match" || window.matchMedia("(max-width: 759px)").matches) {
            window.scrollTo({ top: 0 });
        } else {
            document.getElementById(view)?.scrollIntoView({ block: "start" });
        }
    }, [view]);

    return <>
        <header className="page-heading">
            <div><p className="section-label">CRICKET</p><h1>Match centre</h1></div>
            <ConnectionBadge status={status} />
        </header>
        {error && <Notice retry={retry}>{error}</Notice>}
        <div className="match-layout" data-view={view}>
            <div className="match-primary">
                {match.scorecard ? <>
                    <Scorecard scorecard={match.scorecard} balls={match.balls} />
                    <RecentDeliveries balls={match.balls} />
                </> : !error && <Skeleton className="score-skeleton" label="Loading match score" />}
                {(match.scorecard || !error) && <BallFeed balls={match.balls} />}
            </div>
            <aside className="match-sidebar" aria-label="Fan features">
                <Predictions matchId={matchId} cycle={cycle} startedOvers={match.startedOvers} settlements={match.settlements}
                    revision={revision} online={status === "Live"} />
                <Leaderboard matchId={matchId} cycle={cycle} board={match.leaderboard} dispatch={dispatch}
                    revision={revision} settlements={match.settlements} />
                <FanChat matchId={matchId} messages={match.chat} dispatch={dispatch} revision={revision} active={view === "chat"} />
                <AskMatch matchId={matchId} />
            </aside>
        </div>
    </>;
}
