import express from "express";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import pool from "../config/db.js";
import { authenticate } from "../middleware/auth.middleware.js";
const router = express.Router();

router.post("/signup", async (req, res) => {
    try {
        const { name, email, password } = req.body ?? {};

        // 1. Validate input
        if (
            typeof name !== "string" || !name.trim() || name.trim().length > 100 ||
            typeof email !== "string" || email.trim().length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
            typeof password !== "string" ||
            password.length < 8 ||
            Buffer.byteLength(password, "utf8") > 72
        ) {
            return res.status(400).json({
                message: "Invalid name, email or password"
            });
        }

        // 2. Hash the password
        const passwordHash = await bcrypt.hash(password, 12);

        // 3. Store the user
        const result = await pool.query(
            `INSERT INTO users (name, email, password_hash)
             VALUES ($1, $2, $3)
             RETURNING id, name, email, role`,
            [name.trim(), email.trim().toLowerCase(), passwordHash]
        );

        const user = result.rows[0];

        // 4. Generate JWT
        const token = jwt.sign(
            { sub: String(user.id), role: user.role },
            process.env.JWT_SECRET,
            { algorithm: "HS256", expiresIn: "1d" }
        );

        // 5. Send response
        return res.status(201).json({ token, user });

    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({
                message: "Email already registered"
            });
        }

        return res.status(500).json({
            message: "Internal server error"
        });
    }
});

router.post("/login", async (req, res) => {
    try {
        const { email, password } = req.body ?? {};

        // 1. Validate input
        if (
            typeof email !== "string" || !email.trim() ||
            typeof password !== "string" || !password ||
            Buffer.byteLength(password, "utf8") > 72
        ) {
            return res.status(400).json({
                message: "Invalid email or password"
            });
        }

        // 2. Find the user
        const result = await pool.query(
            "SELECT id, name, email, password_hash, role FROM users WHERE email = $1",
            [email.trim().toLowerCase()]
        );

        const user = result.rows[0];

        if (!user) {
            return res.status(401).json({
                message: "Invalid email or password"
            });
        }

        // 3. Verify password
        const isMatch = await bcrypt.compare(
            password,
            user.password_hash
        );

        if (!isMatch) {
            return res.status(401).json({
                message: "Invalid email or password"
            });
        }

        // 4. Generate token
        const token = jwt.sign(
            { sub: String(user.id), role: user.role },
            process.env.JWT_SECRET,
            { algorithm: "HS256", expiresIn: "1d" }
        );

        // 5. Send safe user information
        return res.status(200).json({
            token,
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                role: user.role
            }
        });

    } catch (error) {
        return res.status(500).json({
            message: "Internal server error"
        });
    }
});


router.get("/me", authenticate, (req, res) => {
    return res.status(200).json({
        user: req.user
    });
});

export default router;
