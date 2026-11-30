import crypto from "crypto";

/**
 * A truthful queue status. The count comes from the central database, not a
 * process-local counter, and there is no artificial "player" added.
 */
export default function QueuedState(input: {
  ticketId: string;
  queued: number;
  estimatedWaitSec: number;
}): string {
  return JSON.stringify({
    payload: {
      ticketId: crypto
        .createHash("md5")
        .update(String(input.ticketId))
        .digest("hex"),
      queuedPlayers: Math.max(0, input.queued),
      estimatedWaitSec: Math.max(1, input.estimatedWaitSec),
      status: {},
      state: "Queued",
    },
    name: "StatusUpdate",
  });
}
