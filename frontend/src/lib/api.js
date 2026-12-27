export class ApiError extends Error {
    constructor(message, status, retryAfter) {
        super(message);
        this.status = status;
        this.retryAfter = retryAfter;
    }
}

export async function api(path, { token, body, method = body === undefined ? "GET" : "POST", signal } = {}) {
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let response;
    try {
        response = await fetch(`/api${path}`, {
            method, headers, signal, cache: "no-store",
            body: body === undefined ? undefined : JSON.stringify(body)
        });
    } catch (error) {
        if (error.name === "AbortError") throw error;
        throw new ApiError("Could not reach the match server. Check your connection and try again.", 0);
    }

    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
        throw new ApiError(data?.message || "The match server is temporarily unavailable.",
            response.status, Number(response.headers.get("Retry-After")) || null);
    }
    return data;
}

export const matchPath = (id, suffix) => `/matches/${encodeURIComponent(id)}/${suffix}`;

export function explainError(error, feature) {
    if (error.status === 401) return "Your session expired. Sign in again to continue.";
    if (error.status === 429) {
        return error.retryAfter ? `Too many attempts. Try again in ${error.retryAfter} seconds.` : error.message;
    }
    if (error.status === 503) return `${feature} is temporarily unavailable. Try again shortly.`;
    return error.message || "Something went wrong. Try again.";
}
