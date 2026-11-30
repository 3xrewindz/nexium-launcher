import WebSocket from "ws";
import { IncomingHttpHeaders } from "http";
import log from "../../../utils/log";
import { decryptAES256 } from "../../../api/matchmaking";
import { getEnv } from "../../../utils";
import Users from "../../../models/Users";
import { AuthorizationPayload } from "../../../interface";
import { DateTime } from "luxon";
import Accounts from "../../../models/Accounts";
import {
  getTicketForAccount,
  latestOpenTicket,
  normalizeRegion,
} from "../../../platform/matchmakingService";

export default {
  async handleAuth(socket: WebSocket, headers: IncomingHttpHeaders): Promise<any> {
    try {
      if (
        !headers.authorization ||
        !headers.authorization.includes("Epic-Signed") ||
        !headers.authorization.includes("mms-player")
      ) {
        socket.close(3000);
        return null;
      }

      const authorizationHeader = headers.authorization.toString().trim();
      // Format: "Epic-Signed mms-player <base64 signature>". Splitting is
      // important: a generic base64 regex also matches the words "Epic" and
      // "mms", which would try to decrypt the scheme name instead of the
      // actual signature.
      const signature = authorizationHeader.split(/\s+/).pop() || "";
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(signature) || signature.length < 24) {
        socket.close(3000);
        return null;
      }

      const decryptedToken: string = decryptAES256(signature, getEnv("CLIENT_SECRET"));
      const payload: AuthorizationPayload = JSON.parse(decryptedToken);

      const user = await Users.findOne({ accountId: payload.accountId }).cacheQuery();
      const account = await Accounts.findOne({ accountId: payload.accountId }).cacheQuery();

      if (!user || !account || user.banned || account.banned) {
        socket.terminate();
        return null;
      }

      const tokenTimestamp: DateTime = DateTime.fromISO(payload.timestamp);
      if (!tokenTimestamp.isValid) {
        socket.terminate();
        return null;
      }
      const age = DateTime.utc().diff(tokenTimestamp).milliseconds;
      if (age > 24 * 60 * 60 * 1000) {
        log.info(`${user.username}'s matchmaking token has expired.`, "HandleAuth");
        socket.terminate();
        return null;
      }

      // A WebSocket without a live ticket is not a queue entry. This prevents
      // an arbitrary signed payload from allocating a server.
      const ticket = payload.ticketId
        ? await getTicketForAccount(payload.ticketId, payload.accountId)
        : await latestOpenTicket(payload.accountId);
      if (!ticket || !["queued", "matched"].includes(ticket.status)) {
        socket.close(3000);
        return null;
      }

      const region = normalizeRegion(payload.region || ticket.region);
      if (!region) {
        socket.close(3000);
        return null;
      }

      return {
        ...payload,
        ticketId: ticket.ticket_id,
        playlist: ticket.playlist,
        buildId: ticket.build_id,
        region,
        customKey: payload.customKey || "NONE",
      } satisfies AuthorizationPayload;
    } catch (error) {
      log.error(
        `An error occurred when trying to HandleAuth: ${(error as Error).message}`,
        "HandleAuth"
      );
      socket.terminate();
      return null;
    }
  },
};
