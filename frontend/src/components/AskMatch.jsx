import { ArrowUpRight, Sparkles } from "lucide-react";
import { useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext.jsx";
import { explainError, matchPath } from "../lib/api.js";
import { Notice, Panel, SignInLink } from "./ui.jsx";

const suggestions = ["What is the current score?", "What is the run rate?", "How many wickets have fallen?",
    "Who scored the most runs?", "What happened on the previous delivery?"];

export function AskMatch({ matchId }) {
    const auth = useAuth();
    const [question, setQuestion] = useState("");
    const [turns, setTurns] = useState([]);
    const [busy, setBusy] = useState(false);
    const field = useRef(null);
    const attempt = useRef(0);

    async function ask(event) {
        event.preventDefault();
        const text = question.trim();
        if (!text || busy || !auth.user) return;
        const id = ++attempt.current;
        setBusy(true);
        setTurns(current => [...current.slice(-9), { id, text, pending: true }]);
        try {
            const { answer } = await auth.request(matchPath(matchId, "ask"), { body: { question: text } });
            setTurns(current => current.map(turn => turn.id === id ? { id, text, answer } : turn));
            setQuestion(value => value.trim() === text ? "" : value);
        } catch (error) {
            setTurns(current => current.map(turn => turn.id === id ? { id, text, error: explainError(error, "Ask the Match") } : turn));
        } finally {
            setBusy(false);
        }
    }

    return <Panel id="ask" title="Ask the Match" icon={Sparkles}>
        <div className="panel-body">
            <p className="panel-intro">Answers are grounded in the current match.</p>
            <div className="suggestions" aria-label="Suggested questions">
                {suggestions.map(item => <button key={item} className="suggestion" type="button" onClick={() => {
                    setQuestion(item); field.current?.focus();
                }}>{item}<ArrowUpRight size={13} aria-hidden="true" /></button>)}
            </div>
            {turns.length > 0 && <div className="ask-turns" aria-live="polite">
                {turns.map(turn => <article key={turn.id} className="ask-turn">
                    <strong>{turn.text}</strong>
                    {turn.pending && <p className="muted">Reading match facts…</p>}
                    {turn.answer && <p>{turn.answer}</p>}
                    {turn.error && <Notice>{turn.error}</Notice>}
                </article>)}
            </div>}
            {auth.user ? <form onSubmit={ask} className="chat-form">
                <label className="sr-only" htmlFor="ask-question">Question about the match</label>
                <textarea id="ask-question" ref={field} rows="2" placeholder="Ask a question…" value={question}
                    onChange={event => setQuestion([...event.target.value].slice(0, 300).join(""))} />
                <div className="form-actions"><small>{[...question].length}/300</small>
                    <button className="button button-primary button-small" disabled={busy || !question.trim()}><Sparkles size={14} /> {busy ? "Asking…" : "Ask"}</button>
                </div>
            </form> : auth.state === "guest" && <SignInLink className="button button-neutral w-full">Sign in to ask</SignInLink>}
        </div>
    </Panel>;
}
