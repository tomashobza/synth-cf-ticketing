import type { NotificationMessage } from "@cf-ticketing/shared";

const event = {
  id: "evt_1",
  name: "Night <Shift>",
  startsAt: "2026-09-01T19:00:00.000Z",
  venueName: "Roxy & Co",
};

export function confirmed(
  overrides: Partial<Extract<NotificationMessage, { type: "order.confirmed" }>> = {},
) {
  return {
    type: "order.confirmed" as const,
    messageId: `order.confirmed:ord_${crypto.randomUUID()}`,
    email: "fan@example.com",
    customerName: "Ada Lovelace",
    orderId: "ord_1",
    event,
    amountCents: 9000,
    currency: "EUR" as const,
    tickets: [
      { ticketId: "tkt_1", seatLabel: "Floor, Row A, Seat 1", qrPayload: "TKT1.tkt_1.evt_1.sig1" },
      { ticketId: "tkt_2", seatLabel: "Floor, Row A, Seat 2", qrPayload: "TKT1.tkt_2.evt_1.sig2" },
    ],
    ...overrides,
  };
}

export function failed(reason = "payment_declined:card_declined"): NotificationMessage {
  return {
    type: "order.failed",
    messageId: `order.failed:ord_${crypto.randomUUID()}`,
    email: "fan@example.com",
    customerName: "Ada",
    orderId: "ord_2",
    event,
    reason,
  };
}

export function refunded(): NotificationMessage {
  return {
    type: "order.refunded",
    messageId: `order.refunded:${crypto.randomUUID()}`,
    email: "fan@example.com",
    customerName: "Ada",
    orderId: "ord_3",
    event,
    amountCents: 4500,
    currency: "USD",
  };
}

export function cancelled(): NotificationMessage {
  return {
    type: "event.cancelled",
    messageId: `event.cancelled:${crypto.randomUUID()}`,
    email: "fan@example.com",
    customerName: "Ada",
    orderId: "ord_4",
    event,
  };
}
