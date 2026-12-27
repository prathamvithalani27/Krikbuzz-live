import { ArrowLeft, Eye, EyeOff, KeyRound } from "lucide-react";
import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext.jsx";
import { Notice } from "../components/ui.jsx";

export function AuthPage({ mode }) {
    const signup = mode === "signup";
    const { signIn } = useAuth();
    const navigate = useNavigate();
    const { state } = useLocation();
    const from = typeof state?.from === "string" && /^\/(?!\/)/.test(state.from) ? state.from : "/";
    const [visible, setVisible] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    async function submit(event) {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const name = data.get("name")?.trim();
        const password = data.get("password");
        if (signup && !name) return setError("Enter a display name.");
        if (new TextEncoder().encode(password).length > 72) return setError("The password is too long.");

        setBusy(true);
        setError("");
        try {
            await signIn(mode, { ...(signup ? { name } : {}), email: data.get("email").trim(), password });
            navigate(from, { replace: true });
        } catch (error) {
            setError(error.message);
        } finally {
            setBusy(false);
        }
    }

    return <section className="auth-wrap">
        <Link to="/" className="back-link"><ArrowLeft size={15} /> Back to match</Link>
        <div className="panel auth-card">
            <span className="panel-icon"><KeyRound size={19} aria-hidden="true" /></span>
            <h1>{signup ? "Create an account" : "Sign in"}</h1>
            <p className="muted">Make predictions, join fan chat, and ask about the match.</p>
            {error && <Notice>{error}</Notice>}
            <form onSubmit={submit} className="auth-form">
                {signup && <label>Display name<input name="name" autoComplete="nickname" maxLength="60" required /></label>}
                <label>Email<input name="email" type="email" autoComplete="email" required /></label>
                <label htmlFor="auth-password">Password</label>
                <div className="password-field">
                    <input id="auth-password" name="password" type={visible ? "text" : "password"}
                        autoComplete={signup ? "new-password" : "current-password"} minLength={signup ? 8 : undefined} required />
                    <button type="button" className="icon-button" aria-label={visible ? "Hide password" : "Show password"}
                        aria-pressed={visible} onClick={() => setVisible(value => !value)}>
                        {visible ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                </div>
                {signup && <p className="muted text-xs">Use at least 8 characters.</p>}
                <button type="submit" className="button button-primary" disabled={busy}>{busy ? "Please wait…" : signup ? "Create account" : "Sign in"}</button>
            </form>
            <p className="auth-alternate">{signup ? "Already have an account?" : "New to Krikbuzz Live?"}{" "}
                <Link to={signup ? "/login" : "/signup"} state={{ from }}>{signup ? "Sign in" : "Create an account"}</Link>
            </p>
        </div>
    </section>;
}
