const MAX_DELAY = 15_000;

export function connectMatch({ matchId, since, onState, onEvent, onOpen }) {
    let stopped = false;
    let socket;
    let retry;
    let gap;
    let attempts = 0;
    let lastSeq = since;
    const pending = new Map();

    function schedule(delay) {
        clearTimeout(retry);
        if (!stopped && navigator.onLine) retry = setTimeout(connect, delay);
    }

    function connect() {
        if (stopped || !navigator.onLine || socket) return;
        onState("Reconnecting");
        const url = new URL("/ws", window.location.href);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        url.search = new URLSearchParams({ matchId, since: lastSeq });
        const current = new WebSocket(url);
        socket = current;

        current.onopen = () => {
            if (socket !== current) return;
            attempts = 0;
            onState("Live");
            onOpen();
        };
        current.onmessage = ({ data }) => {
            if (socket !== current) return;
            let event;
            try { event = JSON.parse(data); } catch { return; }
            if (!event || (event.match_id ?? event.matchId) !== matchId) return;

            if (event.type !== "ball") {
                if (["chat", "leaderboard", "commentary"].includes(event.type)) onEvent(event);
                return;
            }
            if (!Number.isSafeInteger(event.seq) || event.seq <= lastSeq) return;
            pending.set(event.seq, event);
            while (pending.has(lastSeq + 1)) {
                const next = pending.get(++lastSeq);
                pending.delete(lastSeq);
                onEvent(next);
            }
            clearTimeout(gap);
            if (pending.size > 64) current.close();
            else if (pending.size) gap = setTimeout(() => current.close(), 1_500);
        };
        current.onerror = () => current.close();
        current.onclose = () => {
            if (socket !== current) return;
            socket = undefined;
            pending.clear();
            clearTimeout(gap);
            if (!navigator.onLine) return onState("Offline");
            onState("Reconnecting");
            const delay = Math.min(750 * 2 ** attempts++, MAX_DELAY);
            schedule(delay);
        };
    }

    function closeSocket() {
        const current = socket;
        socket = undefined;
        pending.clear();
        clearTimeout(gap);
        clearTimeout(retry);
        if (current) current.close();
    }
    function offline() {
        closeSocket();
        onState("Offline");
    }
    function online() {
        attempts = 0;
        schedule(0);
    }

    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    // A Strict Mode setup/cleanup can cancel before opening a socket.
    if (navigator.onLine) schedule(0);
    else onState("Offline");

    return () => {
        stopped = true;
        closeSocket();
        window.removeEventListener("offline", offline);
        window.removeEventListener("online", online);
    };
}
