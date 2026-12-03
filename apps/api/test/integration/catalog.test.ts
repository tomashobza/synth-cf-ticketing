import { env } from "cloudflare:test";
import type { EventSummary, TicketedEvent, Venue } from "@cf-ticketing/shared";
import { describe, expect, it } from "vitest";
import {
  admin,
  call,
  callJson,
  createEvent,
  createPublishedEvent,
  createVenue,
  futureRange,
  holdSeats,
  publish,
  smallLayout,
  tokenFor,
} from "./helpers.ts";

describe("authentication", () => {
  it("requires a token for admin routes", async () => {
    const res = await callJson("/v1/admin/venues", { expectStatus: 401 });
    expect(res).toMatchObject({ error: { code: "unauthenticated" } });
  });

  it("rejects tokens with the wrong role", async () => {
    const res = await callJson("/v1/admin/venues", {
      token: await tokenFor("scanner"),
      expectStatus: 403,
    });
    expect(res).toMatchObject({ error: { code: "forbidden" } });
  });

  it("rejects forged and malformed tokens", async () => {
    const forged = `${(await tokenFor("admin")).slice(0, -4)}AAAA`;
    expect(await callJson("/v1/admin/venues", { token: forged, expectStatus: 401 })).toMatchObject({
      error: { code: "invalid_token", message: "token bad signature" },
    });
    const res = await call("/v1/admin/venues", { headers: { authorization: "Basic abc" } });
    expect(res.status).toBe(401);
  });

  it("lets admins mint scanner tokens", async () => {
    const { token } = await admin<{ token: string }>("/v1/admin/tokens", {
      body: { sub: "gate-3", role: "scanner", ttlSeconds: 3600 },
      expectStatus: 201,
    });
    const res = await callJson("/v1/scan/verify", {
      token,
      body: { qr: "nope" },
      expectStatus: 200,
    });
    expect(res).toMatchObject({ result: "invalid_signature", admit: false });
  });
});

describe("venues", () => {
  it("creates, reads and lists venues with capacity", async () => {
    const venue = await createVenue({ name: "Lucerna", city: "Brno" });
    expect(venue.capacity).toBe(16);
    const { venue: fetched } = await admin<{ venue: Venue }>(`/v1/admin/venues/${venue.id}`, {
      expectStatus: 200,
    });
    expect(fetched).toEqual(venue);
    const { venues } = await admin<{ venues: Venue[] }>("/v1/admin/venues?city=Brno", {
      expectStatus: 200,
    });
    expect(venues.map((v) => v.id)).toContain(venue.id);
  });

  it("paginates with an opaque cursor", async () => {
    for (let i = 0; i < 3; i++) await createVenue({ city: "Paged" });
    const first = await admin<{ venues: Venue[]; nextCursor: string }>(
      "/v1/admin/venues?city=Paged&limit=2",
      {
        expectStatus: 200,
      },
    );
    expect(first.venues).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const second = await admin<{ venues: Venue[]; nextCursor: string | null }>(
      `/v1/admin/venues?city=Paged&limit=2&cursor=${first.nextCursor}`,
      { expectStatus: 200 },
    );
    expect(second.venues).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.venues, ...second.venues].map((v) => v.id)).size).toBe(3);
    await admin("/v1/admin/venues?cursor=garbage", { expectStatus: 400 });
  });

  it("validates input with field paths", async () => {
    const res = await admin<{ error: { details: { errors: { path: string }[] } } }>(
      "/v1/admin/venues",
      {
        body: {
          name: "",
          city: "X",
          address: "Y",
          timezone: "Nowhere/City",
          layout: { sections: [] },
        },
        expectStatus: 422,
      },
    );
    const paths = res.error.details.errors.map((e) => e.path);
    expect(paths).toEqual(expect.arrayContaining(["name", "timezone", "layout.sections"]));
  });

  it("rejects non-JSON bodies", async () => {
    const res = await call("/v1/admin/venues", {
      method: "POST",
      token: await tokenFor("admin"),
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBe(400);
    const res2 = await call("/v1/admin/venues", {
      method: "POST",
      token: await tokenFor("admin"),
      headers: { "content-type": "text/plain" },
    });
    expect(res2.status).toBe(415);
  });

  it("locks the layout once an event is published", async () => {
    const venue = await createVenue();
    await admin(`/v1/admin/venues/${venue.id}`, {
      method: "PATCH",
      body: { layout: { sections: [smallLayout.sections[0]] } },
      expectStatus: 200,
    });
    await publish((await createEvent(venue.id, { priceTiers: { FLOOR: 1000 } })).id);
    await admin(`/v1/admin/venues/${venue.id}`, {
      method: "PATCH",
      body: { layout: smallLayout },
      expectStatus: 409,
    });
    const { venue: renamed } = await admin<{ venue: Venue }>(`/v1/admin/venues/${venue.id}`, {
      method: "PATCH",
      body: { name: "Renamed" },
      expectStatus: 200,
    });
    expect(renamed.name).toBe("Renamed");
  });

  it("404s unknown and malformed ids", async () => {
    await admin(`/v1/admin/venues/ven_${"0".repeat(32)}`, { expectStatus: 404 });
    await admin("/v1/admin/venues/not-an-id", { expectStatus: 404 });
  });
});

describe("events", () => {
  it("requires price tiers that match the venue sections", async () => {
    const venue = await createVenue();
    const res = await admin<{ error: { details: unknown } }>("/v1/admin/events", {
      body: {
        venueId: venue.id,
        name: "Bad tiers",
        currency: "EUR",
        priceTiers: { FLOOR: 100, VIP: 900 },
        ...futureRange(),
      },
      expectStatus: 422,
    });
    expect(res.error.details).toEqual({ missing: ["BAL"], unknown: ["VIP"] });
  });

  it("rejects events for unknown venues", async () => {
    await admin("/v1/admin/events", {
      body: {
        venueId: `ven_${"f".repeat(32)}`,
        name: "Ghost",
        currency: "EUR",
        priceTiers: { A: 1 },
        ...futureRange(),
      },
      expectStatus: 422,
    });
  });

  it("keeps drafts private until published", async () => {
    const venue = await createVenue();
    const draft = await createEvent(venue.id);
    expect(draft.status).toBe("draft");
    await callJson(`/v1/events/${draft.id}`, { expectStatus: 404 });
    await callJson(`/v1/events/${draft.id}/holds`, {
      body: { seatIds: ["FLOOR-A-1"] },
      expectStatus: 404,
    });

    const published = await publish(draft.id);
    expect(published.status).toBe("on_sale");
    const detail = await callJson<{ event: TicketedEvent; venue: Venue }>(
      `/v1/events/${draft.id}`,
      {
        expectStatus: 200,
      },
    );
    expect(detail.venue.layout).toEqual(smallLayout);
    await admin(`/v1/admin/events/${draft.id}/publish`, { method: "POST", expectStatus: 409 });
  });

  it("refuses to publish events that already ended", async () => {
    const venue = await createVenue();
    const past = await createEvent(venue.id, {
      startsAt: "2020-01-01T19:00:00Z",
      endsAt: "2020-01-01T22:00:00Z",
    });
    await admin(`/v1/admin/events/${past.id}/publish`, { method: "POST", expectStatus: 409 });
  });

  it("exposes availability for published events", async () => {
    const { event } = await createPublishedEvent();
    await holdSeats(event.id, ["FLOOR-A-1"]);
    const avail = await callJson<{ counts: Record<string, number>; onSale: boolean }>(
      `/v1/events/${event.id}/availability`,
      { expectStatus: 200 },
    );
    expect(avail.onSale).toBe(true);
    expect(avail.counts).toEqual({ available: 15, held: 1, sold: 0 });
    const adminView = await admin<{ inventory: Record<string, number> }>(
      `/v1/admin/events/${event.id}`,
      {
        expectStatus: 200,
      },
    );
    expect(adminView.inventory).toEqual({ available: 15, held: 1, sold: 0 });
  });

  it("validates edits against the existing schedule", async () => {
    const venue = await createVenue();
    const event = await createEvent(venue.id);
    await admin(`/v1/admin/events/${event.id}`, {
      method: "PATCH",
      body: { endsAt: "2001-01-01T00:00:00Z" },
      expectStatus: 422,
    });
    const { event: renamed } = await admin<{ event: TicketedEvent }>(
      `/v1/admin/events/${event.id}`,
      {
        method: "PATCH",
        body: { name: "Renamed" },
        expectStatus: 200,
      },
    );
    expect(renamed.name).toBe("Renamed");
  });

  it("reprices on-sale inventory when tiers change", async () => {
    const { event } = await createPublishedEvent();
    await admin(`/v1/admin/events/${event.id}`, {
      method: "PATCH",
      body: { priceTiers: { FLOOR: 9000, BAL: 100 } },
      expectStatus: 200,
    });
    const { hold } = await holdSeats(event.id, ["FLOOR-A-1", "BAL-1-1"]);
    expect(hold.amountCents).toBe(9100);
  });

  it("filters the admin event list by status", async () => {
    const venue = await createVenue();
    const draft = await createEvent(venue.id);
    const live = await publish((await createEvent(venue.id)).id);
    const { events } = await admin<{ events: TicketedEvent[] }>(
      `/v1/admin/events?venueId=${venue.id}&status=on_sale`,
      { expectStatus: 200 },
    );
    expect(events.map((e) => e.id)).toEqual([live.id]);
    expect(events.map((e) => e.id)).not.toContain(draft.id);
    await admin("/v1/admin/events?status=bogus", { expectStatus: 422 });
  });
});

describe("listing cache", () => {
  it("serves listings from KV and invalidates on publish and cancel", async () => {
    const venue = await createVenue();
    const first = await call("/v1/events");
    expect(first.headers.get("x-cache")).toBe("MISS");
    const second = await call("/v1/events");
    expect(second.headers.get("x-cache")).toBe("HIT");

    const event = await publish((await createEvent(venue.id, { name: "Fresh Show" })).id);
    const afterPublish = await call("/v1/events");
    expect(afterPublish.headers.get("x-cache")).toBe("MISS");
    const { events } = (await afterPublish.json()) as { events: EventSummary[] };
    const summary = events.find((e) => e.id === event.id);
    expect(summary).toMatchObject({
      name: "Fresh Show",
      venue: { id: venue.id, name: "Roxy", city: "Prague" },
      minPriceCents: 2500,
      maxPriceCents: 4500,
    });

    await admin(`/v1/admin/events/${event.id}/cancel`, { method: "POST", expectStatus: 200 });
    const afterCancel = (await callJson<{ events: EventSummary[] }>("/v1/events")).events;
    expect(afterCancel.map((e) => e.id)).not.toContain(event.id);
  });

  it("caches event detail and drops it on edit", async () => {
    const { event } = await createPublishedEvent();
    expect((await call(`/v1/events/${event.id}`)).headers.get("x-cache")).toBe("MISS");
    expect((await call(`/v1/events/${event.id}`)).headers.get("x-cache")).toBe("HIT");
    expect(await env.LISTINGS_CACHE.get(`event:v1:${event.id}`)).not.toBeNull();
    await admin(`/v1/admin/events/${event.id}`, {
      method: "PATCH",
      body: { name: "Edited" },
      expectStatus: 200,
    });
    const res = await call(`/v1/events/${event.id}`);
    expect(res.headers.get("x-cache")).toBe("MISS");
    expect(((await res.json()) as { event: TicketedEvent }).event.name).toBe("Edited");
  });
});

describe("event cancellation", () => {
  it("closes sales and blocks edits", async () => {
    const { event } = await createPublishedEvent();
    const res = await admin<{ event: TicketedEvent; notifiedOrders: number }>(
      `/v1/admin/events/${event.id}/cancel`,
      { method: "POST", expectStatus: 200 },
    );
    expect(res.event.status).toBe("cancelled");
    expect(res.notifiedOrders).toBe(0);
    await callJson(`/v1/events/${event.id}/holds`, {
      body: { seatIds: ["FLOOR-A-1"] },
      expectStatus: 409,
    });
    await admin(`/v1/admin/events/${event.id}`, {
      method: "PATCH",
      body: { name: "x" },
      expectStatus: 409,
    });
    await admin(`/v1/admin/events/${event.id}/cancel`, { method: "POST", expectStatus: 409 });
  });
});

describe("holds over HTTP", () => {
  it("returns 409 with the contested seats", async () => {
    const { event } = await createPublishedEvent();
    await holdSeats(event.id, ["FLOOR-B-1", "FLOOR-B-2"]);
    const res = await callJson<{ error: { code: string; details: { seatIds: string[] } } }>(
      `/v1/events/${event.id}/holds`,
      { body: { seatIds: ["FLOOR-B-2", "FLOOR-B-3"] }, expectStatus: 409 },
    );
    expect(res.error).toMatchObject({
      code: "seats_unavailable",
      details: { seatIds: ["FLOOR-B-2"] },
    });
  });

  it("enforces the per-event seat limit", async () => {
    const { event } = await createPublishedEvent({ maxSeatsPerOrder: 2 });
    await callJson(`/v1/events/${event.id}/holds`, {
      body: { seatIds: ["FLOOR-A-1", "FLOOR-A-2", "FLOOR-A-3"] },
      expectStatus: 422,
    });
  });

  it("reads and releases a hold", async () => {
    const { event } = await createPublishedEvent();
    const { hold } = await holdSeats(event.id, ["BAL-1-1"]);
    const got = await callJson<{ hold: { status: string } }>(
      `/v1/events/${event.id}/holds/${hold.holdId}`,
      {
        expectStatus: 200,
      },
    );
    expect(got.hold.status).toBe("active");
    await callJson(`/v1/events/${event.id}/holds/${hold.holdId}`, {
      method: "DELETE",
      expectStatus: 200,
    });
    await callJson(`/v1/events/${event.id}/holds/${hold.holdId}`, {
      method: "DELETE",
      expectStatus: 409,
    });
    await holdSeats(event.id, ["BAL-1-1"]);
  });

  it("handles a burst of concurrent HTTP holds without double booking", async () => {
    const { event } = await createPublishedEvent();
    const responses = await Promise.all(
      Array.from({ length: 12 }, () =>
        call(`/v1/events/${event.id}/holds`, { body: { seatIds: ["FLOOR-A-3", "FLOOR-A-4"] } }),
      ),
    );
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(11);
  });
});

describe("misc", () => {
  it("answers CORS preflights for allowed origins only", async () => {
    const ok = await call("/v1/events", {
      method: "OPTIONS",
      headers: { origin: "http://localhost:8703", "access-control-request-method": "POST" },
    });
    expect(ok.headers.get("access-control-allow-origin")).toBe("http://localhost:8703");
    const denied = await call("/v1/events", {
      method: "OPTIONS",
      headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(denied.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("returns JSON 404s for unknown routes", async () => {
    expect(await callJson("/nope", { expectStatus: 404 })).toEqual({
      error: { code: "not_found", message: "route not found" },
    });
  });
});
