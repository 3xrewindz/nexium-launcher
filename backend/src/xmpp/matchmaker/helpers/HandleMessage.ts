import HandleAuth from "../modules/HandleAuth";
import WebSocket from "ws";
import express from "express";
import { IncomingHttpHeaders } from "http";
import log from "../../../utils/log";
import SendMessage from "../modules/SendMessage";
import ConnectingState from "../states/ConnectingState";
import QueuedState from "../states/QueuedState";
import SessionAssignmentState from "../states/SessionAssignmentState";
import JoinState from "../states/JoinState";
import {
  cancelTicket,
  getAssignment,
  getTicketForAccount,
  queueSnapshot,
} from "../../../platform/matchmakingService";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export default {
  async handleMessage(
    socket: WebSocket,
    request: express.Request,
    headers: IncomingHttpHeaders
  ): Promise<void> {
    (global as any).MMClients?.push({ socket });

    const authorization = await HandleAuth.handleAuth(socket, headers);
    if (!authorization?.ticketId) {
      if (socket.readyState === WebSocket.OPEN) socket.close(3000, "Invalid matchmaking ticket");
      return;
    }

    let leftQueue = false;
    const deadline = Date.now() + 10 * 60 * 1000;
    socket.on("close", () => {
      if (!leftQueue) {
        // The player closed the game before being matched. Do not keep a
        // phantom queue entry that could be allocated to a server.
        void cancelTicket(authorization.ticketId, authorization.accountId).catch(() => undefined);
      }
    });

    try {
      await SendMessage(socket, ConnectingState(), 120);

      while (socket.readyState === WebSocket.OPEN && Date.now() < deadline) {
        const ticket = await getTicketForAccount(authorization.ticketId, authorization.accountId);
        if (!ticket) break;

        if (ticket.status === "matched") {
          const assignment = await getAssignment(ticket);
          if (!assignment) {
            log.error(
              `Ticket ${ticket.ticket_id} is matched but its server is missing.`,
              "Matchmaker"
            );
            socket.close(3000, "Assigned server is unavailable");
            return;
          }
          leftQueue = true;
          await SendMessage(
            socket,
            SessionAssignmentState(assignment.sessionId),
            250
          );
          await SendMessage(
            socket,
            JoinState(assignment.server, assignment.sessionId),
            250
          );
          // Keep the socket alive: the client can finish session negotiation
          // without being disconnected before it reads the Play message.
          return;
        }

        if (ticket.status === "cancelled" || ticket.status === "expired") {
          socket.close(3000, "Matchmaking ticket is no longer active");
          return;
        }

        const snapshot = await queueSnapshot(
          ticket.region,
          ticket.playlist,
          ticket.build_id
        );
        await SendMessage(
          socket,
          QueuedState({
            ticketId: ticket.ticket_id,
            queued: snapshot.queued,
            estimatedWaitSec: snapshot.estimatedWaitSec,
          }),
          1000
        );
      }
    } catch (error) {
      log.error(`Error handling WebSocket message: ${(error as Error).message}`, "Matchmaker");
      if (socket.readyState === WebSocket.OPEN) socket.close(1011, "Matchmaking error");
    }
  },
};
