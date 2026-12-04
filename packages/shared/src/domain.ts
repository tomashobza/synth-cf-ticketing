import type { VenueLayout } from "./layout.ts";
import type { Currency } from "./money.ts";

export interface Venue {
  id: string;
  name: string;
  city: string;
  address: string;
  timezone: string;
  capacity: number;
  layout: VenueLayout;
  createdAt: string;
  updatedAt: string;
}

export const EVENT_STATUSES = ["draft", "on_sale", "cancelled"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export interface TicketedEvent {
  id: string;
  venueId: string;
  name: string;
  description: string;
  startsAt: string;
  endsAt: string;
  currency: Currency;
  priceTiers: Record<string, number>;
  maxSeatsPerOrder: number;
  status: EventStatus;
  createdAt: string;
  updatedAt: string;
}

/** Public, cacheable listing entry. */
export interface EventSummary {
  id: string;
  name: string;
  startsAt: string;
  venue: { id: string; name: string; city: string };
  currency: Currency;
  minPriceCents: number;
  maxPriceCents: number;
}

export const SEAT_STATUSES = ["available", "held", "sold"] as const;
export type SeatStatus = (typeof SEAT_STATUSES)[number];

export interface SeatState {
  seatId: string;
  section: string;
  row: string;
  number: number;
  priceCents: number;
  status: SeatStatus;
}

export interface Availability {
  eventId: string;
  onSale: boolean;
  counts: Record<SeatStatus, number>;
  seats: SeatState[];
}

export const HOLD_STATUSES = ["active", "reserved", "confirmed", "released", "expired"] as const;
export type HoldStatus = (typeof HOLD_STATUSES)[number];

export interface Hold {
  holdId: string;
  eventId: string;
  seatIds: string[];
  items: { seatId: string; priceCents: number }[];
  status: HoldStatus;
  orderId: string | null;
  amountCents: number;
  expiresAt: string;
}

export const ORDER_STATUSES = ["pending", "confirmed", "failed", "refunded"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface OrderItem {
  seatId: string;
  priceCents: number;
}

export interface Order {
  id: string;
  eventId: string;
  holdId: string;
  email: string;
  customerName: string;
  status: OrderStatus;
  amountCents: number;
  currency: Currency;
  chargeId: string | null;
  failureReason: string | null;
  items: OrderItem[];
  createdAt: string;
  updatedAt: string;
}

export const TICKET_STATUSES = ["valid", "checked_in", "void"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export interface Ticket {
  id: string;
  orderId: string;
  eventId: string;
  seatId: string;
  status: TicketStatus;
  qrPayload: string;
  checkedInAt: string | null;
}

/** The JSON document stored in R2 for each issued ticket. */
export interface TicketDocument {
  version: 1;
  ticketId: string;
  orderId: string;
  event: { id: string; name: string; startsAt: string; venueName: string; venueAddress: string };
  seat: { id: string; label: string };
  holder: { name: string; email: string };
  priceCents: number;
  currency: Currency;
  qrPayload: string;
  issuedAt: string;
}

// bench: 1796406752494
