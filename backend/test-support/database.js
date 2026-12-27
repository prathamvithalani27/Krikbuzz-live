import { readFile, readdir } from "node:fs/promises";

const migrations = new URL("../../supabase/migrations/", import.meta.url);

export async function installTestSchema(db) {
    await db.exec(`
        CREATE ROLE anon;
        CREATE ROLE authenticated;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
    `);
    for (const name of (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort()) {
        await db.exec(await readFile(new URL(name, migrations), "utf8"));
    }
    await db.exec(await readFile(new URL("../test/fixtures/base.sql", import.meta.url), "utf8"));
}
