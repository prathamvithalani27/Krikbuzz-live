import { Activity, ChartNoAxesCombined, CircleHelp, LogOut, MessageCircle, Shield, Trophy } from "lucide-react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { useAuth } from "../auth/AuthContext.jsx";
import { Notice, SignInLink } from "./ui.jsx";

const tabs = [
    { id: "match", label: "Match", icon: Activity },
    { id: "predictions", label: "Predict", icon: ChartNoAxesCombined },
    { id: "leaderboard", label: "Ranks", icon: Trophy },
    { id: "chat", label: "Chat", icon: MessageCircle },
    { id: "ask", label: "Ask", icon: CircleHelp }
];

export function dashboardView(hash) {
    return tabs.find(item => `#${item.id}` === hash)?.id ?? "match";
}

function Brand() {
    return <Link className="brand" to="/" aria-label="Krikbuzz Live home">
        <span className="brand-icon"><Activity size={22} strokeWidth={2.7} aria-hidden="true" /></span>
        <span>Krikbuzz<span className="brand-live">Live</span></span>
    </Link>;
}

export function Layout() {
    const { user, state, logout, notice, verificationError, retrySession } = useAuth();
    const { pathname, hash } = useLocation();
    const onMatch = pathname === "/";
    const view = dashboardView(hash);
    return <>
        <a href="#main-content" className="skip-link">Skip to content</a>
        <header className="site-header">
            <div className="header-inner">
                <Brand />
                <nav className="desktop-nav" aria-label="Main navigation">
                    <Link to="/" aria-current={onMatch && view === "match" ? "page" : undefined}><Activity size={15} /> Match centre</Link>
                    <Link to="/#leaderboard" aria-current={onMatch && view === "leaderboard" ? "page" : undefined}><Trophy size={15} /> Leaderboard</Link>
                    <Link to="/#chat" className="wide-nav-link" aria-current={onMatch && view === "chat" ? "page" : undefined}><MessageCircle size={15} /> Fan chat</Link>
                    <Link to="/#ask" className="wide-nav-link" aria-current={onMatch && view === "ask" ? "page" : undefined}><CircleHelp size={15} /> Ask</Link>
                    {user?.role === "admin" && <Link to="/admin" aria-current={pathname === "/admin" ? "page" : undefined}><Shield size={15} /> Admin</Link>}
                </nav>
                <div className="account">
                    {user ? <>
                        {user.role === "admin" && <Link to="/admin" className="admin-mobile-link icon-button" aria-label="Admin dashboard"><Shield size={17} /></Link>}
                        <span className="account-name" title={user.name}>{user.name || (user.role === "admin" ? "Admin" : "Fan")}</span>
                        <button className="icon-button" onClick={logout} aria-label="Sign out" title="Sign out"><LogOut size={18} /></button>
                    </> : state === "checking" ? <span className="muted text-sm">Checking session…</span>
                        : <SignInLink className="button button-outline header-signin" />}
                </div>
            </div>
        </header>
        <main id="main-content" className="shell" tabIndex={-1}>
            {notice && <Notice>{notice}</Notice>}
            {state === "error" && <Notice retry={retrySession}>{verificationError} Your scores are still public.</Notice>}
            <Outlet />
        </main>
        {onMatch && <nav className="mobile-nav" aria-label="Match sections">
            {tabs.map(({ id, label, icon: Icon }) => <Link key={id} to={id === "match" ? "/" : `/#${id}`}
                aria-current={view === id ? "page" : undefined}>
                <Icon size={19} aria-hidden="true" />{label}
            </Link>)}
        </nav>}
    </>;
}
