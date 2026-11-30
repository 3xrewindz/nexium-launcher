import crypto from "crypto";

export default function SessionAssignmentState(sessionId: string): string {
  const matchId = crypto.createHash("md5").update(String(sessionId)).digest("hex");
  return JSON.stringify({
    payload: {
      matchId,
      state: "SessionAssignment",
    },
    name: "StatusUpdate",
  });
}
