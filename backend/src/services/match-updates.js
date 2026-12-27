import { EventEmitter } from "node:events";

export const matchUpdates = new EventEmitter();

export function publishMatchUpdate(event) {
    try {
        matchUpdates.emit("update", event);
    } catch {
        console.warn("Failed to broadcast match update", event.type);
    }
}
