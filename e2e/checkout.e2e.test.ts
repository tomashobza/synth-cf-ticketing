import { execFileSync } from "node:child_process";
import path from "node:path";
import type { Availability, Order, Ticket } from "@cf-ticketing/shared";
import { beforeAll, describe, expect, inject, it, vi } from "vitest";
import { adminToken, apiCall, seed } from "../scripts/seed.ts";

const root = path.resolve(import.meta.dirname, "..");
const baseUrl = inject("baseUrl");
const api = `${baseUrl}/api`;

async function json<T>(
  route: string,
  init: RequestInit = {},
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${api}${route}`, {
    ...init,
    headers: { "content-type": "application/json", ...init.headers },
  });
  return { status: res.status, body: (await res.json()) as T };
}

function outboxSubjects(email: string): string[] {
  const out = execFileSync(
    "pnpm",
    [
      "exec",
      "wrangler",
      "d1",
      "execute",
      "notifications-db",
      "--local",
      "-c",
      "apps/notifications/wrangler.jsonc",
      "--persist-to",
      inject("persistDir"),
      "--json",
      "--command",
      `SELECT subject FROM fake_outbox WHERE to_addr = '${email}'`,
    ],
    { cwd: root, encoding: "utf8", env: { ...process.env, CI: "1" } },
  );
  const parsed = JSON.parse(out) as { results: { subject: string }[] }[];
  return parsed.flatMap((r) => r.results.map((x) => x.subject));
}

async function buy(eventId: string, seatIds: string[], email: string, paymentToken: string) {
  const hold = await json<{ hold: { holdId: string } }>(`/v1/events/${eventId}/holds`, {
    method: "POST",
    body: JSON.stringify({ seatIds }),
  });
  expect(hold.status).toBe(201);
  const created = await json<{ order: Order; orderToken: string }>("/v1/orders", {
    method: "POST",
    body: JSON.stringify({
      eventId,
      holdId: hold.body.hold.holdId,
      email,
      customerName: "E2E Tester",
      paymentToken,
    }),
  });
  expect(created.status).toBe(202);
  const auth = { authorization: `Bearer ${created.body.orderToken}` };
  let order = created.body.order;
  await vi.waitFor(
    async () => {
      order = (await json<{ order: Order }>(`/v1/orders/${order.id}`, { headers: auth })).body
        .order;
      expect(order.status).not.toBe("pending");
    },
    { timeout: 45_000, interval: 500 },
  );
  return { order, auth };
}

let eventId = "";

beforeAll(async () => {
  const { eventIds } = await seed(api);
  eventId = eventIds[1] ?? "";
});

describe("full stack through wrangler dev", () => {
  it("serves the SPA from static assets", async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<main id="app"></main>');
    const deepLink = await fetch(`${baseUrl}/some/client/route`);
    expect(deepLink.status).toBe(200);
  });

  it("lists seeded events", async () => {
    const { body } = await json<{ events: { id: string; name: string }[] }>("/v1/events");
    expect(body.events.map((e) => e.name)).toEqual(
      expect.arrayContaining(["Late Night Techno", "The Marriage of Figaro"]),
    );
  });

  it("buys tickets end to end, emails them and admits at the gate", async () => {
    const { order, auth } = await buy(
      eventId,
      ["FLOOR-1-1", "FLOOR-1-2"],
      "e2e@example.com",
      "tok_flaky_1",
    );
    expect(order.status).toBe("confirmed");

    const { body: availability } = await json<Availability>(`/v1/events/${eventId}/availability`);
    expect(availability.counts.sold).toBe(2);

    const { body } = await json<{ tickets: Ticket[] }>(`/v1/orders/${order.id}/tickets`, {
      headers: auth,
    });
    expect(body.tickets).toHaveLength(2);

    await vi.waitFor(
      () =>
        expect(outboxSubjects("e2e@example.com")).toEqual(["Your 2 tickets for Late Night Techno"]),
      {
        timeout: 30_000,
        interval: 1000,
      },
    );

    const admin = await adminToken();
    const { token: scanner } = await apiCall<{ token: string }>(
      api,
      admin,
      "POST",
      "/v1/admin/tokens",
      {
        sub: "gate-1",
        role: "scanner",
      },
    );
    const scan = () =>
      json<{ result: string }>("/v1/scan/verify", {
        method: "POST",
        headers: { authorization: `Bearer ${scanner}` },
        body: JSON.stringify({ qr: body.tickets[0]?.qrPayload }),
      });
    expect((await scan()).body.result).toBe("admitted");
    expect((await scan()).body.result).toBe("already_checked_in");
  });

  it("fails a declined checkout, releases the seats and tells the buyer", async () => {
    const { order } = await buy(eventId, ["FLOOR-2-5"], "declined@example.com", "tok_declined");
    expect(order).toMatchObject({
      status: "failed",
      failureReason: "payment_declined:card_declined",
    });
    const { body: availability } = await json<Availability>(`/v1/events/${eventId}/availability`);
    expect(availability.seats.find((s) => s.seatId === "FLOOR-2-5")?.status).toBe("available");
    await vi.waitFor(
      () =>
        expect(outboxSubjects("declined@example.com")).toEqual([
          "We couldn't complete your order for Late Night Techno",
        ]),
      { timeout: 30_000, interval: 1000 },
    );
  });

  it("prevents double booking across concurrent buyers", async () => {
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () =>
        fetch(`${api}/v1/events/${eventId}/holds`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ seatIds: ["FLOOR-4-9", "FLOOR-4-10"] }),
        }).then((r) => r.status),
      ),
    );
    expect(attempts.filter((s) => s === 201)).toHaveLength(1);
  });
});
