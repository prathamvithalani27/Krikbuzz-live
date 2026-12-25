import pg from "pg";
import fs from "node:fs";

const { Pool } = pg;

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: {
        rejectUnauthorized: true,
        ca: fs.readFileSync(
            new URL("./prod-ca-2021.crt", import.meta.url),
            "utf8"
        )
    }
});

export default pool;