import { ArrowLeft, Play, Shield } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthContext.jsx";
import { Scorecard } from "../components/Scorecard.jsx";
import { ConnectionBadge, Notice, Panel, SignInLink, Skeleton } from "../components/ui.jsx";
import { useLiveMatch } from "../hooks/useLiveMatch.js";
import { explainError } from "../lib/api.js";

const matchId = "demo";

function AdminControls() {
    const { request } = useAuth();
    const { match, status, error, retry } = useLiveMatch(matchId);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState(null);

    async function simulate() {
        if (busy) return;
        setBusy(true);
        setResult(null);
        try {
            const { ball } = await request("/matches/demo/simulate", { method: "POST" });
            setResult({ seq: ball.seq });
        } catch (error) {
            setResult({ error: explainError(error, "Simulation") });
        } finally {
            setBusy(false);
        }
    }

    const current = match.scorecard?.innings.at(-1);
    return <>
        <header className="page-heading">
            <div><p className="section-label">DEMO CONTROL</p><h1>Admin dashboard</h1></div>
            <ConnectionBadge status={status} />
        </header>
        {error && <Notice retry={retry}>{error}</Notice>}
        <div className="match-layout admin-layout">
            {match.scorecard ? <Scorecard scorecard={match.scorecard} balls={match.balls} />
                : !error && <Skeleton className="score-skeleton" label="Loading demo match" />}
            <Panel id="simulation" title="Simulation controls" icon={Shield}>
                <div className="panel-body">
                    <p className="panel-intro">Advance the same scripted demo that fans see live.</p>
                    <dl className="admin-details">
                        <div><dt>Match ID</dt><dd>{matchId}</dd></div>
                        <div><dt>Current cycle</dt><dd>{match.scorecard?.cycleId ?? "—"}</dd></div>
                        <div><dt>Latest delivery</dt><dd>{match.scorecard ? `#${match.lastSeq}` : "—"}</dd></div>
                        <div><dt>Innings</dt><dd>{match.scorecard ? current?.innings ?? 1 : "—"}</dd></div>
                    </dl>
                    {result?.error && <Notice>{result.error}</Notice>}
                    {result?.seq && <p className="success-text" role="status">Delivery #{result.seq} committed{match.lastSeq >= result.seq ? " and visible live." : ". Waiting for the live update…"}</p>}
                    <button className="button button-primary w-full" onClick={simulate} disabled={busy || !match.scorecard}>
                        <Play size={16} aria-hidden="true" /> {busy ? "Simulating…" : "Simulate next ball"}
                    </button>
                    <Link to="/" className="back-link"><ArrowLeft size={14} /> Back to match</Link>
                </div>
            </Panel>
        </div>
    </>;
}

export function AdminPage() {
    const auth = useAuth();
    if (auth.state === "checking") return <Skeleton className="score-skeleton" label="Verifying admin session" />;
    if (auth.user?.role === "admin") return <AdminControls />;
    return <Panel id="admin-access" title="Admin access required" icon={Shield} className="access-panel">
        <div className="panel-body">
            <p className="panel-intro">Sign in with an admin account to manage the demo simulation.</p>
            {auth.state === "guest" ? <SignInLink>Sign in as admin</SignInLink> : <Link to="/" className="button button-neutral">Back to match</Link>}
        </div>
    </Panel>;
}
