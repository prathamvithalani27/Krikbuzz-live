import express from "express";
import pool from "./config/db.js";
import authRoutes from "./routes/auth.routes.js";
const app = express();
app.use(express.json());
app.use("/api/auth", authRoutes);
const PORT = process.env.PORT || 5000;

app.get("/api/health", (req, res) => {
    res.json({ status: "ok" });
});

try {
    const result = await pool.query("SELECT NOW()");
    console.log("Database connected successfully:", result.rows[0]);
} catch (error) {
    console.error("Database connection failed:", error);
    process.exit(1);
}

app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});