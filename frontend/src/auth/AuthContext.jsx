import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api } from "../lib/api.js";

const AuthContext = createContext(null);
const STORAGE_KEY = "krikbuzz.session";

function restoreSession() {
    try {
        const stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
        return typeof stored?.token === "string" ? stored : null;
    } catch {
        return null;
    }
}

export function AuthProvider({ children }) {
    const [session, setSession] = useState(restoreSession);
    const [verified, setVerified] = useState(null);
    const [verificationError, setVerificationError] = useState("");
    const [notice, setNotice] = useState("");
    const [attempt, setAttempt] = useState(0);
    const token = session?.token;
    const user = token && verified?.token === token ? verified.user : null;

    useEffect(() => {
        try {
            if (session) localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
            else localStorage.removeItem(STORAGE_KEY);
        } catch { /* Session still works in memory if storage is unavailable. */ }
    }, [session]);

    const expire = useCallback(expiredToken => {
        setSession(current => current?.token === expiredToken ? null : current);
        setNotice("Your session expired. Sign in again to continue.");
    }, []);

    useEffect(() => {
        if (!session) return;
        const controller = new AbortController();
        api("/auth/me", { token: session.token, signal: controller.signal }).then(({ user }) => {
            if (controller.signal.aborted) return;
            const name = String(session.userId) === String(user.id) ? session.name : undefined;
            setVerified({ token: session.token, user: { ...user, name: user.name ?? name } });
            setVerificationError("");
        }).catch(error => {
            if (controller.signal.aborted) return;
            if (error.status === 401) expire(session.token);
            else setVerificationError(error.message);
        });
        return () => controller.abort();
    }, [attempt, expire, session]);

    const request = useCallback(async (path, options) => {
        try {
            return await api(path, { ...options, token });
        } catch (error) {
            if (error.status === 401 && token) expire(token);
            throw error;
        }
    }, [expire, token]);

    async function signIn(mode, body, signal) {
        const { token, user } = await api(`/auth/${mode}`, { body, signal });
        if (signal?.aborted) throw new DOMException("Authentication cancelled", "AbortError");
        if (typeof token !== "string" || !token.trim() || !Number.isInteger(user?.id) ||
            typeof user.name !== "string" || !["fan", "admin"].includes(user.role)) {
            throw new Error("The match server returned an invalid session. Try signing in again.");
        }
        setNotice("");
        setVerificationError("");
        setVerified({ token, user });
        setSession({ token, userId: user.id, name: user.name });
    }

    function logout() {
        setSession(null);
        setVerified(null);
        setNotice("");
        setVerificationError("");
    }

    function retrySession() {
        setVerificationError("");
        setAttempt(value => value + 1);
    }

    const state = user ? "ready" : token ? (verificationError ? "error" : "checking") : "guest";
    return <AuthContext.Provider value={{ user, state, notice, verificationError, request, signIn, logout, retrySession }}>
        {children}
    </AuthContext.Provider>;
}

export function useAuth() {
    return useContext(AuthContext);
}
