import { existsSync } from "node:fs";
import { defineConfig } from "@playwright/test";

const installedEdge = process.platform === "win32" && existsSync("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe");

export default defineConfig({
    testDir: "./tests",
    workers: 2,
    use: {
        baseURL: "http://127.0.0.1:5173",
        channel: process.env.PLAYWRIGHT_CHANNEL || (installedEdge ? "msedge" : undefined),
        viewport: { width: 1440, height: 1000 }
    },
    webServer: {
        command: "npm run dev -- --strictPort",
        url: "http://127.0.0.1:5173",
        reuseExistingServer: !process.env.CI,
        timeout: 20_000
    }
});
