import { useEffect, useReducer, useState } from "react";
import { api, matchPath } from "../lib/api.js";
import { connectMatch } from "../lib/liveSocket.js";
import { initialMatch, matchReducer } from "../lib/matchState.js";

export function useLiveMatch(matchId) {
    const [match, dispatch] = useReducer(matchReducer, initialMatch);
    const [status, setStatus] = useState(navigator.onLine ? "Reconnecting" : "Offline");
    const [revision, setRevision] = useState(0);
    const [attempt, setAttempt] = useState(0);
    const [error, setError] = useState("");

    useEffect(() => {
        const request = new AbortController();
        let disconnect;
        const getSnapshot = () => api(matchPath(matchId, "snapshot"), { signal: request.signal });

        getSnapshot().then(snapshot => {
            if (request.signal.aborted) return;
            dispatch({ type: "snapshot", data: snapshot });
            disconnect = connectMatch({
                matchId, since: snapshot.lastSeq, onState: setStatus,
                onOpen() {
                    setRevision(value => value + 1);
                    getSnapshot().then(({ balls }) => {
                        if (!request.signal.aborted) dispatch({ type: "persistedCommentary", balls });
                    }).catch(() => {});
                },
                onEvent(event) {
                    if (event.type === "ball") dispatch({ type: "ball", ball: event });
                    if (event.type === "commentary") dispatch({ type: "commentary", seq: event.seq, text: event.commentary });
                    if (event.type === "leaderboard") dispatch({ type: "leaderboard", data: event });
                    if (event.type === "chat") dispatch({ type: "chat", messages: [event.message] });
                }
            });
        }).catch(error => {
            if (request.signal.aborted) return;
            setError(error.message);
            setStatus("Offline");
        });

        function reloadOnOnline() {
            if (disconnect) return;
            setError("");
            setStatus("Reconnecting");
            setAttempt(value => value + 1);
        }
        window.addEventListener("online", reloadOnOnline);
        return () => { request.abort(); disconnect?.(); window.removeEventListener("online", reloadOnOnline); };
    }, [attempt, matchId]);

    function retry() {
        setError("");
        setStatus(navigator.onLine ? "Reconnecting" : "Offline");
        setAttempt(value => value + 1);
    }

    return { match, dispatch, status, revision, error, retry };
}
