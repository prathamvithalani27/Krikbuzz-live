import { Trophy } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../auth/AuthContext.jsx";
import { api, matchPath } from "../lib/api.js";
import { EmptyState, Notice, Panel, Skeleton } from "./ui.jsx";

export function Leaderboard({ matchId, cycle, board, dispatch, revision, settlements }) {
    const { user } = useAuth();
    const [scope, setScope] = useState("cycle");
    const [allTime, setAllTime] = useState(null);
    const [errors, setErrors] = useState({});

    const load = useCallback(async (scope, signal) => {
        try {
            const payload = await api(matchPath(matchId, `leaderboard?scope=${scope}`), { signal });
            if (signal?.aborted) return;
            setErrors(previous => ({ ...previous, [scope]: "" }));
            if (scope === "all") setAllTime(payload.leaderboard);
            else dispatch({ type: "leaderboard", data: payload });
        } catch (error) {
            if (!signal?.aborted) setErrors(previous => ({ ...previous, [scope]: error.message }));
        }
    }, [dispatch, matchId]);

    useEffect(() => {
        const controller = new AbortController();
        load("cycle", controller.signal);
        return () => controller.abort();
    }, [cycle, load, revision]);

    useEffect(() => {
        if (scope !== "all") return;
        const controller = new AbortController();
        load("all", controller.signal);
        return () => controller.abort();
    }, [load, revision, scope, settlements]);

    const rows = scope === "all" ? allTime : board && board.cycleId === cycle ? board.leaderboard : null;
    return <Panel id="leaderboard" title="Leaderboard" icon={Trophy}>
        <div className="panel-body">
            <div className="segmented" role="group" aria-label="Leaderboard scope">
                <button type="button" aria-pressed={scope === "cycle"} onClick={() => setScope("cycle")}>This cycle</button>
                <button type="button" aria-pressed={scope === "all"} onClick={() => setScope("all")}>All time</button>
            </div>
            {errors[scope] && <Notice retry={() => load(scope)}>{errors[scope]}</Notice>}
            {rows === null && !errors[scope] && <Skeleton className="short-skeleton" label="Loading leaderboard" />}
            {rows?.length === 0 && <EmptyState icon={Trophy} title="No points on the board yet">
                Rankings appear when the first predictions settle.
            </EmptyState>}
            {rows?.length > 0 && <table className="leader-table">
                <thead><tr><th scope="col">Rank</th><th scope="col">Fan</th><th scope="col">Pts</th><th scope="col">Settled</th><th scope="col">Exact</th></tr></thead>
                <tbody>{rows.map(entry => {
                    const own = user && String(user.id) === String(entry.userId);
                    return <tr key={entry.userId} className={own ? "own-rank" : ""}>
                        <td><span className={entry.rank === 1 ? "top-rank" : undefined}>{entry.rank}</span></td>
                        <th scope="row">{entry.userName}{own && <small> You</small>}</th>
                        <td className="points">{entry.totalPoints}</td><td>{entry.settledPredictions}</td><td>{entry.exactPredictions}</td>
                    </tr>;
                })}</tbody>
            </table>}
        </div>
    </Panel>;
}
