import { ArrowRight, CircleAlert, RotateCw } from "lucide-react";
import { Link, useLocation } from "react-router-dom";

export function Panel({ id, title, icon: Icon, action, children, className = "" }) {
    return <section id={id} className={`panel ${className}`} aria-labelledby={`${id}-heading`}>
        <header className="panel-heading">
            <div className="flex min-w-0 items-center gap-3">
                {Icon && <span className="panel-icon"><Icon size={17} aria-hidden="true" /></span>}
                <h2 id={`${id}-heading`}>{title}</h2>
            </div>
            {action}
        </header>
        {children}
    </section>;
}

export function SignInLink({ children = "Sign in", className = "button button-primary" }) {
    const location = useLocation();
    return <Link className={className} to="/login" state={{ from: location.pathname + location.hash }}>
        {children}<ArrowRight size={15} aria-hidden="true" />
    </Link>;
}

export function Notice({ children, retry }) {
    return <div className="notice" role="alert">
        <CircleAlert size={17} aria-hidden="true" /> <span>{children}</span>
        {retry && <button className="button button-small button-neutral" onClick={retry}><RotateCw size={14} /> Retry</button>}
    </div>;
}

export function EmptyState({ icon: Icon, title, children }) {
    return <div className="empty-state">
        {Icon && <Icon size={21} aria-hidden="true" />}
        <div><strong>{title}</strong>{children && <p>{children}</p>}</div>
    </div>;
}

export function Skeleton({ className = "", label = "Loading" }) {
    return <div className={`skeleton ${className}`} role="status" aria-label={label} />;
}

export function ConnectionBadge({ status }) {
    return <span className={`connection connection-${status.toLowerCase()}`} role="status" aria-label={`Connection ${status}`}>
        <span className="connection-dot" />{status}
    </span>;
}
