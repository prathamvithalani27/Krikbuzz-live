import { once } from "node:events";
import { createHttpServer } from "./app.js";
import pool from "./config/db.js";
import { startSimulator } from "./services/simulator.service.js";

const PORT = Number(process.env.PORT || 5000);

if (!process.env.DATABASE_URL?.trim() || !process.env.JWT_SECRET?.trim()) {
    console.error("Set DATABASE_URL and JWT_SECRET before starting the backend.");
    process.exit(1);
}
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
    console.error("PORT must be a valid TCP port.");
    process.exit(1);
}

try {
    const { rows: missing } = await pool.query(
        `SELECT name FROM unnest($1::text[]) AS t(name)
         WHERE to_regclass('public.' || name) IS NULL`,
        [["users", "matches", "balls", "predictions", "chat_messages"]]
    );
    if (missing.length) {
        console.error(`Missing database tables: ${missing.map(row => row.name).join(", ")}. Follow the migration instructions.`);
        await pool.end();
        process.exit(1);
    }

    const { rows: [demo] } = await pool.query("SELECT status FROM matches WHERE id = $1", ["demo"]);
    if (demo?.status !== "live") {
        console.error("A live demo match is required before startup. Follow the database seed instructions.");
        await pool.end();
        process.exit(1);
    }

    const server = createHttpServer();
    const listening = once(server, "listening");
    server.listen(PORT, "0.0.0.0");
    await listening;
    console.log(`Server is running on port ${PORT}`);
    const simulator = startSimulator();
    let stopping = false;

    async function shutdown() {
        if (stopping) return;
        stopping = true;
        clearInterval(simulator);
        const deadline = setTimeout(() => process.exit(1), 12_000);
        deadline.unref();
        try {
            await server.shutdown();
            await pool.end();
        } catch (error) {
            console.error("Backend shutdown failed", error.code ?? "unknown");
            process.exitCode = 1;
        } finally {
            clearTimeout(deadline);
        }
    }

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
} catch (error) {
    console.error("Backend startup failed", error.code ?? "unknown");
    await pool.end();
    process.exitCode = 1;
}
