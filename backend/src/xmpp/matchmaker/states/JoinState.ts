import crypto from "crypto";
import { ServerRow } from "../../../platform/matchmakingService";

export default function JoinState(server: ServerRow, sessionId: string): string {
  const matchId = crypto.createHash("md5").update(String(sessionId)).digest("hex");
  return JSON.stringify({
    payload: {
      matchId,
      sessionId,
      joinDelaySec: 3,
    },
    name: "Play",
  });
}
