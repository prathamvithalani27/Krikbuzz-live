import pool from "../config/db.js";
import { recordBall } from "./ball.service.js";
import { demoDeliveries } from "../data/demo.deliveries.js";

let queue = Promise.resolve();
let queued = 0;

export async function simulateNextBall() {
    if (queued >= 16) throw Object.assign(new Error("Simulation queue is full"), { code: "SIMULATION_BUSY" });
    queued++;
    const job = queue.then(async () => {
        const result = await pool.query(
            `SELECT COUNT(b.id)::integer AS delivered
             FROM matches m
             LEFT JOIN balls b
             ON b.match_id = m.id
             AND b.cycle_id = m.cycle_id
             WHERE m.id = 'demo'
             GROUP BY m.id`
        );

        if (!result.rows.length) {
            throw new Error("Demo match not found");
        }

        const delivered = result.rows[0].delivered;
        const startNewCycle = delivered >= demoDeliveries.length;

        const index = startNewCycle ? 0 : delivered;

        return recordBall(
            "demo",
            demoDeliveries[index],
            startNewCycle
        );
    });

    queue = job.catch(() => {});
    try {
        return await job;
    } finally {
        queued--;
    }
}

export function startSimulator() {
    let running = false;

    return setInterval(async () => {
        if (running) return;

        running = true;

        try {
            const ball = await simulateNextBall();

            console.log(
                `Ball ${ball.seq} | Cycle ${ball.cycle_id}`
            );

        } catch (error) {
            console.error("Simulator error", error.code ?? "unknown");

        } finally {
            running = false;
        }
    }, 3000);
}
