import {
  type Currency,
  seatLabel,
  sha256Hex,
  signTicketPayload,
  type TicketDocument,
  type VenueLayout,
} from "@cf-ticketing/shared";
import { insertTickets, type NewTicket } from "../db/tickets.ts";

export interface IssueTicketsInput {
  orderId: string;
  customerName: string;
  email: string;
  currency: Currency;
  items: { seatId: string; priceCents: number }[];
  event: { id: string; name: string; startsAt: string };
  venue: { name: string; address: string; layout: VenueLayout };
}

export interface IssuedTicket {
  ticketId: string;
  seatId: string;
  seatLabel: string;
  qrPayload: string;
}

/** Derived from (order, seat) so a retried issuing step produces the same ids. */
export async function ticketIdFor(orderId: string, seatId: string): Promise<string> {
  return `tkt_${(await sha256Hex(`${orderId}:${seatId}`)).slice(0, 32)}`;
}

export function ticketObjectKey(eventId: string, orderId: string, ticketId: string): string {
  return `tickets/${eventId}/${orderId}/${ticketId}.json`;
}

export async function issueTickets(
  env: Env,
  input: IssueTicketsInput,
  now = new Date(),
): Promise<IssuedTicket[]> {
  const issued: IssuedTicket[] = [];
  const rows: NewTicket[] = [];
  for (const item of input.items) {
    const ticketId = await ticketIdFor(input.orderId, item.seatId);
    const qrPayload = await signTicketPayload(env.TICKET_SIGNING_SECRET, ticketId, input.event.id);
    const label = seatLabel(item.seatId, input.venue.layout);
    const key = ticketObjectKey(input.event.id, input.orderId, ticketId);
    const doc: TicketDocument = {
      version: 1,
      ticketId,
      orderId: input.orderId,
      event: {
        id: input.event.id,
        name: input.event.name,
        startsAt: input.event.startsAt,
        venueName: input.venue.name,
        venueAddress: input.venue.address,
      },
      seat: { id: item.seatId, label },
      holder: { name: input.customerName, email: input.email },
      priceCents: item.priceCents,
      currency: input.currency,
      qrPayload,
      issuedAt: now.toISOString(),
    };
    await env.TICKETS.put(key, JSON.stringify(doc, null, 2), {
      httpMetadata: { contentType: "application/json" },
      customMetadata: { orderId: input.orderId, eventId: input.event.id },
    });
    rows.push({
      id: ticketId,
      orderId: input.orderId,
      eventId: input.event.id,
      seatId: item.seatId,
      qrPayload,
      r2Key: key,
    });
    issued.push({ ticketId, seatId: item.seatId, seatLabel: label, qrPayload });
  }
  await insertTickets(env.DB, rows, now);
  return issued;
}
