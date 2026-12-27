import jwt from "jsonwebtoken";
import pool from "../config/db.js";

export const authenticate = async (req, res, next) => {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? "")?.[1];

    if (!token) {
        return res.status(401).json({
            message: "Authentication required"
        });
    }


    let decoded;

    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET, {
            algorithms: ["HS256"]
        });
    } catch (error) {
        return res.status(401).json({
            message: "Invalid or expired token"
        });
    }

    if (typeof decoded?.sub !== "string" || !/^[1-9]\d{0,9}$/.test(decoded.sub) || Number(decoded.sub) > 2_147_483_647) {
        return res.status(401).json({ message: "Invalid or expired token" });
    }

    try {
        const result = await pool.query(
            "SELECT id, role FROM users WHERE id = $1",
            [decoded.sub]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                message: "User not found"
            });
        }

        req.user = result.rows[0];
        next();

    } catch (error) {
        return res.status(500).json({
            message: "Internal server error"
        });
    }
};

export const requireAdmin = (req, res, next) => {
    if (!req.user) {
        return res.status(401).json({
            message: "Authentication required"
        });
    }

    if (req.user.role !== "admin") {
        return res.status(403).json({
            message: "Admin access required"
        });
    }

    next();
};

export const requireFan = (req, res, next) => {
    if (req.user?.role !== "fan") {
        return res.status(403).json({ message: "Fan access required" });
    }

    next();
};
