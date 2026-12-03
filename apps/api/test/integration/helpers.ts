import { env, SELF } from "cloudflare:test";
import {
  type CreateVenueInput,
  issueToken,
  type Role,
  type TicketedEvent,
  type Venue,
} from "@cf-ticketing/shared";
import { expect } from "vitest";

export const BASE = "https://api.test";

export async function tokenFor(role: Role, sub = `${role}-user`): Promise<string> {
  return issueToken(env.API_TOKEN_SECRET, { sub, role, ttlSeconds: 3600 });
}

export interface CallOptions {
  method?: string;
  body?: unknown;
  token?: string | null;
  headers?: Record<string, string>;
}

export async function call(path: string, opts: CallOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  return SELF.fetch(`${BASE}${path}`, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers,
    body: opts.body === undefined ? null : JSON.stringify(opts.body),
  });
}

export async function callJson<T = Record<string, unknown>>(
  path: string,
  opts: CallOptions & { expectStatus?: number } = {},
): Promise<T> {
  const res = await call(path, opts);
  const text = await res.text();
  if (opts.expectStatus !== undefined) {
    expect(res.status, `${opts.method ?? "GET"} ${path} -> ${text}`).toBe(opts.expectStatus);
  }
  return JSON.parse(text) as T;
}

export async function admin<T = Record<string, unknown>>(
  path: string,
  opts: Omit<CallOptions, "token"> & { expectStatus?: number } = {},
): Promise<T> {
  return callJson<T>(path, { ...opts, token: await tokenFor("admin") });
}

export const smallLayout: CreateVenueInput["layout"] = {
  sections: [
    {
      id: "FLOOR",
      name: "Floor",
      rows: [
        { label: "A", seats: 6 },
        { label: "B", seats: 6 },
      ],
    },
    { id: "BAL", name: "Balcony", rows: [{ label: "1", seats: 4 }] },
  ],
};

export async function createVenue(overrides: Partial<CreateVenueInput> = {}): Promise<Venue> {
  const { venue } = await admin<{ venue: Venue }>("/v1/admin/venues", {
    body: {
      name: "Roxy",
      city: "Prague",
      address: "Dlouhá 33",
      timezone: "Europe/Prague",
      layout: smallLayout,
      ...overrides,
    },
    expectStatus: 201,
  });
  return venue;
}

export function futureRange(daysFromNow = 30) {
  const start = new Date(Date.now() + daysFromNow * 86400_000);
  const end = new Date(start.getTime() + 3 * 3600_000);
  return { startsAt: start.toISOString(), endsAt: end.toISOString() };
}

export async function createEvent(
  venueId: string,
  overrides: Record<string, unknown> = {},
): Promise<TicketedEvent> {
  const { event } = await admin<{ event: TicketedEvent }>("/v1/admin/events", {
    body: {
      venueId,
      name: "Night Shift",
      description: "Live set",
      currency: "EUR",
      priceTiers: { FLOOR: 4500, BAL: 2500 },
      maxSeatsPerOrder: 6,
      ...futureRange(),
      ...overrides,
    },
    expectStatus: 201,
  });
  return event;
}

export async function publish(eventId: string): Promise<TicketedEvent> {
  const { event } = await admin<{ event: TicketedEvent }>(`/v1/admin/events/${eventId}/publish`, {
    method: "POST",
    expectStatus: 200,
  });
  return event;
}

export async function createPublishedEvent(overrides: Record<string, unknown> = {}) {
  const venue = await createVenue();
  const event = await publish((await createEvent(venue.id, overrides)).id);
  return { venue, event };
}

export async function holdSeats(eventId: string, seatIds: string[]) {
  return callJson<{
    hold: { holdId: string; amountCents: number; expiresAt: string; status: string };
  }>(`/v1/events/${eventId}/holds`, { body: { seatIds }, expectStatus: 201 });
}
