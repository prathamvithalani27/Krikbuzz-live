import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
    const { BACKEND_ORIGIN = "http://127.0.0.1:5000" } = loadEnv(mode, process.cwd(), "BACKEND_");
    const proxy = {
        "/api": { target: BACKEND_ORIGIN },
        "/ws": { target: BACKEND_ORIGIN, ws: true }
    };
    return {
        plugins: [react(), tailwindcss()],
        server: { host: "127.0.0.1", port: 5173, proxy },
        preview: { host: "127.0.0.1", port: 4173, proxy }
    };
});
