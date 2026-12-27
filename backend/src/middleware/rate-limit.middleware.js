export function createRateLimit({ limit, windowMs, message, now = Date.now }) {
    const attempts = new Map();
    const cleanup = setInterval(() => {
        const cutoff = now() - windowMs;
        for (const [userId, timestamps] of attempts) {
            if (timestamps.at(-1) <= cutoff) attempts.delete(userId);
        }
    }, windowMs);
    cleanup.unref();

    function middleware(req, res, next) {
        const userId = req.user.id;
        const timestamp = now();
        const recent = (attempts.get(userId) ?? []).filter(at => at > timestamp - windowMs);

        if (recent.length >= limit) {
            const seconds = Math.ceil((recent[0] + windowMs - timestamp) / 1_000);
            return res.set("Retry-After", String(seconds)).status(429).json({ message });
        }

        // Reserve the attempt synchronously before the route can wait on I/O.
        recent.push(timestamp);
        attempts.set(userId, recent);
        next();
    }

    return { middleware, close: () => clearInterval(cleanup) };
}
