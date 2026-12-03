import { VerifyTicketSchema, verifyTicketPayload } from "@cf-ticketing/shared";
import { Hono } from "hono";
import { getEvent } from "../db/events.ts";
import { checkInTicket, getTicket } from "../db/tickets.ts";
import { requireRole } from "../http/auth.ts";
import type { AppEnv } from "../http/types.ts";
import { parseBody } from "../http/validate.ts";

export const scanRoutes = new Hono<AppEnv>();

scanRoutes.use("*", requireRole("scanner", "admin"));

type ScanResult =
  | "admitted"
  | "valid"
  | "already_checked_in"
  | "void"
  | "event_cancelled"
  | "invalid_signature"
  | "unknown_ticket";

/** Always 200: gate staff need a verdict, and every verdict is an expected outcome. */
scanRoutes.post("/verify", async (c) => {
  const input = await parseBody(c, VerifyTicketSchema);
  const reply = (result: ScanResult, extra: Record<string, unknown> = {}) =>
    c.json({ result, admit: result === "admitted" || result === "valid", ...extra });

  const payload = await verifyTicketPayload(c.env.TICKET_SIGNING_SECRET, input.qr);
  if (!payload) return reply("invalid_signature");
  const ticket = await getTicket(c.env.DB, payload.ticketId);
  if (!ticket || ticket.eventId !== payload.eventId) return reply("unknown_ticket");
  const details = { ticketId: ticket.id, seatId: ticket.seatId, eventId: ticket.eventId };
  const event = await getEvent(c.env.DB, ticket.eventId);
  if (event?.status === "cancelled") return reply("event_cancelled", details);
  if (ticket.status === "void") return reply("void", details);
  if (ticket.status === "checked_in") {
    return reply("already_checked_in", { ...details, checkedInAt: ticket.checkedInAt });
  }
  if (!input.checkIn) return reply("valid", details);
  if (await checkInTicket(c.env.DB, ticket.id)) return reply("admitted", details);
  // lost the race against another scanner
  const latest = await getTicket(c.env.DB, ticket.id);
  return reply("already_checked_in", { ...details, checkedInAt: latest?.checkedInAt ?? null });
});
