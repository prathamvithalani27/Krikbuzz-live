import { ChevronUp, MessageCircle, Send } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext.jsx";
import { api, explainError, matchPath } from "../lib/api.js";
import { CHAT_LIMIT } from "../lib/matchState.js";
import { EmptyState, Notice, Panel, SignInLink, Skeleton } from "./ui.jsx";

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const initials = name => name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toUpperCase()).join("");

export function FanChat({ matchId, messages, dispatch, revision, active }) {
    const auth = useAuth();
    const [text, setText] = useState("");
    const [sending, setSending] = useState(false);
    const [error, setError] = useState("");
    const [loadError, setLoadError] = useState("");
    const [loading, setLoading] = useState(true);
    const [olderBusy, setOlderBusy] = useState(false);
    const [before, setBefore] = useState(null);
    const scroll = useRef(null);
    const nearBottom = useRef(true);
    const olderLoaded = useRef(false);
    const previousScroll = useRef(null);

    const load = useCallback(async signal => {
        try {
            const page = await api(matchPath(matchId, "chat?limit=50"), { signal });
            if (signal?.aborted) return;
            dispatch({ type: "chat", messages: page.messages });
            if (!olderLoaded.current) setBefore(page.nextBefore);
            setLoadError("");
        } catch (error) {
            if (!signal?.aborted) setLoadError(error.message);
        } finally {
            if (!signal?.aborted) setLoading(false);
        }
    }, [dispatch, matchId]);

    useEffect(() => {
        const controller = new AbortController();
        load(controller.signal);
        return () => controller.abort();
    }, [load, revision]);

    useLayoutEffect(() => {
        const element = scroll.current;
        if (element && previousScroll.current) {
            const { height, top } = previousScroll.current;
            previousScroll.current = null;
            element.scrollTop = top + element.scrollHeight - height;
        } else if (nearBottom.current && element) {
            element.scrollTop = element.scrollHeight;
        }
    }, [active, messages]);

    async function loadOlder() {
        if (!before || olderBusy) return;
        setOlderBusy(true);
        setLoadError("");
        try {
            const limit = Math.min(50, CHAT_LIMIT - messages.length);
            if (limit <= 0) return;
            const page = await api(matchPath(matchId, `chat?limit=${limit}&before=${before}`));
            const element = scroll.current;
            if (element) previousScroll.current = { height: element.scrollHeight, top: element.scrollTop };
            olderLoaded.current = true;
            dispatch({ type: "chat", messages: page.messages });
            setBefore(page.nextBefore);
        } catch (error) {
            setLoadError(error.message);
        } finally {
            setOlderBusy(false);
        }
    }

    async function send(event) {
        event.preventDefault();
        const message = text.trim();
        if (!message || sending || !auth.user) return;
        setSending(true);
        setError("");
        try {
            const payload = await auth.request(matchPath(matchId, "chat"), { body: { text: message } });
            dispatch({ type: "chat", messages: [payload.message] });
            setText(value => value.trim() === message ? "" : value);
        } catch (error) {
            setError(explainError(error, "Chat moderation"));
        } finally {
            setSending(false);
        }
    }

    return <Panel id="chat" title="Fan chat" icon={MessageCircle}>
        <div className="panel-body">
            {loadError && <Notice retry={() => load()}>{loadError}</Notice>}
            {before && messages.length < CHAT_LIMIT && <button className="button button-neutral button-small history-button" onClick={loadOlder} disabled={olderBusy}>
                <ChevronUp size={14} /> {olderBusy ? "Loading…" : "Load older messages"}
            </button>}
            <div className="chat-scroll" ref={scroll} aria-label="Chat messages" tabIndex={0}
                onScroll={event => {
                    const element = event.currentTarget;
                    nearBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 72;
                }}>
                {loading && !messages.length && <Skeleton className="short-skeleton" label="Loading chat" />}
                {!loading && !messages.length && !loadError && <EmptyState icon={MessageCircle} title="The chat is quiet">Start the conversation about this match.</EmptyState>}
                {messages.map(message => <article className="chat-message" key={message.id}>
                    <span className="chat-avatar" aria-hidden="true">{initials(message.userName)}</span>
                    <div className="min-w-0"><div className="chat-byline"><strong>{message.userName}</strong><time dateTime={message.createdAt}>{clock.format(new Date(message.createdAt))}</time></div>
                        <p>{message.text}</p>
                    </div>
                </article>)}
            </div>
            {error && <Notice>{error}</Notice>}
            {auth.user ? <form onSubmit={send} className="chat-form">
                <label className="sr-only" htmlFor="chat-text">Your chat message</label>
                <textarea id="chat-text" rows="2" placeholder="Talk about the match…" value={text}
                    onChange={event => setText([...event.target.value].slice(0, 500).join(""))} />
                <div className="form-actions"><small>{[...text].length}/500</small>
                    <button type="submit" className="button button-primary button-small" disabled={sending || !text.trim()}><Send size={14} /> {sending ? "Sending…" : "Send"}</button>
                </div>
            </form> : auth.state === "guest" && <SignInLink className="button button-neutral w-full">Sign in to chat</SignInLink>}
            <p className="privacy-note">Gemini moderates chat. Keep sensitive personal information private.</p>
        </div>
    </Panel>;
}
