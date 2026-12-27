import pg from "pg";
import fs from "node:fs";

const { Pool } = pg;

export function verifiedConnectionString(value) {
    if (!value) return undefined;
    let url;
    try {
        url = new URL(value);
    } catch {
        throw new Error("DATABASE_URL must be a valid PostgreSQL URI");
    }
    if (!["postgres:", "postgresql:"].includes(url.protocol)) {
        throw new Error("DATABASE_URL must be a valid PostgreSQL URI");
    }
    // node-postgres can replace the entire verified TLS object with these URI options.
    for (const name of ["ssl", "sslmode", "sslcert", "sslkey", "sslrootcert", "sslnegotiation"]) {
        url.searchParams.delete(name);
    }
    return url.toString();
}

const pool = new Pool({
    connectionString: verifiedConnectionString(process.env.DATABASE_URL),
    connectionTimeoutMillis: 5_000,
    statement_timeout: 10_000,
    ssl: {
        rejectUnauthorized: true,
        ca: fs.readFileSync(
            new URL("./prod-ca-2021.crt", import.meta.url),
            "utf8"
        )
    }
});

pool.on("connect", client => {
    // The pool removes its idle listener while a client is checked out.
    client.on("error", error => console.error("Database connection error", error.code ?? "unknown"));
});
pool.on("error", () => { /* The client listener already logged this idle error. */ });

export default pool;
