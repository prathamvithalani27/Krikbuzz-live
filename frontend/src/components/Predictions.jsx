import { ChartNoAxesCombined, ChevronDown, Lock, Target } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext.jsx";
import { explainError, matchPath } from "../lib/api.js";
import { Notice, Panel, SignInLink } from "./ui.jsx";

const overs = [1, 2].flatMap(innings => [0, 1].map(over => ({ innings, over, id: `${innings}:${over}` })));
const buckets = [{ value: "0-5", label: "0–5" }, { value: "6-10", label: "6–10" }, { value: "11+", label: "11+" }];

export function Predictions({ matchId, cycle, startedOvers, settlements, revision, online }) {
    const { state, user, request } = useAuth();
    const [result, setResult] = useState(null);
    const [loadError, setLoadError] = useState("");
    const [target, setTarget] = useState(null);
    const [bucket, setBucket] = useState("");
    const [sending, setSending] = useState(false);
    const [feedback, setFeedback] = useState(null);
    const requestId = useRef(0);
    const fan = user?.role === "fan";
    const predictions = result && result.cycleId === cycle && result.userId === user?.id ? result.predictions : [];
    const predictionByOver = new Map(predictions.map(row => [`${row.innings}:${row.over_number}`, row]));
    const currentTarget = target && target.cycle === cycle ? target : null;
    const selected = overs.find(row => row.id === currentTarget?.id) ||
        overs.find(row => !startedOvers.includes(row.id) && !predictionByOver.has(row.id)) ||
        overs.find(row => !startedOvers.includes(row.id)) || overs.at(-1);
    const existing = predictionByOver.get(selected.id);
    const locked = startedOvers.includes(selected.id);
    const selectedBucket = existing?.bucket ?? (currentTarget?.id === selected.id ? bucket : "");
    const displayedFeedback = feedback?.cycle === cycle ? feedback : null;

    const load = useCallback(async signal => {
        if (!fan || !cycle) return;
        const id = ++requestId.current;
        try {
            const payload = await request(matchPath(matchId, "predictions"), { signal });
            if (!signal?.aborted && id === requestId.current) {
                setResult({ ...payload, userId: user.id });
                setLoadError("");
            }
        } catch (error) {
            if (!signal?.aborted && id === requestId.current) setLoadError(explainError(error, "Predictions"));
        }
    }, [cycle, fan, matchId, request, user?.id]);

    useEffect(() => {
        const controller = new AbortController();
        load(controller.signal);
        return () => controller.abort();
    }, [load, revision, settlements]);

    async function submit() {
        if (!fan || !cycle || !online || locked || existing || !selectedBucket || sending) return;
        setSending(true);
        setFeedback(null);
        try {
            const { prediction } = await request(matchPath(matchId, "predictions"), {
                body: { innings: selected.innings, over: selected.over, bucket: selectedBucket, cycleId: cycle }
            });
            setResult(current => ({
                cycleId: prediction.cycle_id, userId: user.id,
                predictions: [...(current?.cycleId === prediction.cycle_id ? current.predictions.filter(row => row.id !== prediction.id) : []), prediction]
            }));
            setFeedback({ cycle, text: "Prediction submitted." });
            load();
        } catch (error) {
            setFeedback({ cycle, error: true, text: explainError(error, "Predictions") });
            if (error.status === 409) load();
        } finally {
            setSending(false);
        }
    }

    return <Panel id="predictions" title="Over predictions" icon={ChartNoAxesCombined}>
        <div className="panel-body">
            <p className="panel-intro">Pick the total runs before the over starts.</p>
            <label className="field-caption" htmlFor="prediction-over">Select over</label>
            <div className="select-wrap">
                <select id="prediction-over" value={selected.id} onChange={event => {
                    setTarget({ cycle, id: event.target.value }); setBucket(""); setFeedback(null);
                }}>
                    {overs.map(row => <option value={row.id} key={row.id}>
                        Innings {row.innings} · Over {row.over + 1}{startedOvers.includes(row.id) ? " · Locked" : ""}
                    </option>)}
                </select><ChevronDown size={15} aria-hidden="true" />
            </div>
            <div className="bucket-grid" aria-label="Predicted runs" role="group">
                {buckets.map(item => <button key={item.value} type="button" className="bucket" aria-pressed={selectedBucket === item.value}
                    disabled={locked || Boolean(existing) || sending} onClick={() => { setTarget({ cycle, id: selected.id }); setBucket(item.value); }}>
                    <strong>{item.label}</strong><span>runs</span>
                </button>)}
            </div>
            {displayedFeedback?.error && <Notice>{displayedFeedback.text}</Notice>}
            {displayedFeedback && !displayedFeedback.error && <p className="success-text" role="status">{displayedFeedback.text}</p>}
            {fan && loadError && <Notice retry={() => load()}>{loadError}</Notice>}
            {existing ? <div className="prediction-state"><Target size={15} />
                {existing.status === "settled" ? `Settled · ${existing.actual_runs} runs · ${existing.points} pts` : locked ? "Locked · awaiting settlement" : "Pending · prediction saved"}
            </div> : locked ? <div className="prediction-state"><Lock size={15} /> Over locked</div>
                : state === "guest" ? <SignInLink className="button button-primary w-full">Sign in to predict</SignInLink>
                    : !fan ? <p className="muted text-sm">{state === "checking" ? "Checking session…" : "Predictions are open to fan accounts."}</p>
                        : <button className="button button-primary w-full" onClick={submit} disabled={!selectedBucket || !online || sending || !cycle}>
                            {sending ? "Submitting…" : online ? "Submit prediction" : "Waiting for live connection"}
                        </button>}
            <div className="prediction-rules" aria-label="Scoring rules">
                <span><strong>10</strong> exact</span><span><strong>3</strong> adjacent</span><span><strong>0</strong> incorrect</span>
            </div>
            {predictions.length > 0 && <div className="my-predictions">
                <h3>Your predictions</h3>
                <ul>{predictions.map(row => <li key={row.id}>
                    <span>Innings {row.innings} · Over {row.over_number + 1}</span>
                    <strong>{row.bucket} · {row.status === "settled" ? `${row.actual_runs} actual · ${row.points} pts` :
                        startedOvers.includes(`${row.innings}:${row.over_number}`) ? "Locked" : "Pending"}</strong>
                </li>)}</ul>
            </div>}
        </div>
    </Panel>;
}
