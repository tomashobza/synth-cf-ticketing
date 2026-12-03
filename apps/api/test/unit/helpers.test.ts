import { describe, expect, it } from "vitest";
import { reasonOf } from "../../src/checkout/reasons.ts";
import { ticketIdFor, ticketObjectKey } from "../../src/checkout/tickets.ts";
import { decodeCursor, encodeCursor, toPage } from "../../src/db/pagination.ts";
import { checkPriceTiers, inventorySeats } from "../../src/events/pricing.ts";
import { ApiError } from "../../src/http/errors.ts";

const layout = {
  sections: [
    { id: "A", name: "A", rows: [{ label: "1", seats: 2 }] },
    { id: "B", name: "B", rows: [{ label: "1", seats: 1 }] },
  ],
};

describe("price tiers", () => {
  it("accepts exactly matching tiers and prices every seat", () => {
    expect(() => checkPriceTiers(layout, { A: 100, B: 50 })).not.toThrow();
    expect(inventorySeats(layout, { A: 100, B: 50 })).toEqual([
      { seatId: "A-1-1", section: "A", row: "1", number: 1, priceCents: 100 },
      { seatId: "A-1-2", section: "A", row: "1", number: 2, priceCents: 100 },
      { seatId: "B-1-1", section: "B", row: "1", number: 1, priceCents: 50 },
    ]);
  });

  it("reports missing and unknown sections", () => {
    try {
      checkPriceTiers(layout, { A: 100, C: 1 });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).details).toEqual({ missing: ["B"], unknown: ["C"] });
    }
  });
});

describe("reasonOf", () => {
  it.each([
    [new Error("payment_declined:card_declined"), "payment_declined:card_declined"],
    [
      new Error("NonRetryableError: reserve_failed:hold_not_active"),
      "reserve_failed:hold_not_active",
    ],
    [
      new Error("Error: NonRetryableError: confirm_failed:d1_unavailable"),
      "confirm_failed:d1_unavailable",
    ],
    [new Error("order_not_found: ord_1"), "order_not_found"],
    [new Error("Something Weird"), "fallback"],
    ["plain_string", "plain_string"],
  ])("extracts %s", (error, expected) => {
    expect(reasonOf(error, "fallback")).toBe(expected);
  });
});

describe("pagination", () => {
  it("round-trips cursors and rejects garbage", () => {
    const cursor = { createdAt: "2026-01-01T00:00:00.000Z", id: "ven_1" };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(decodeCursor(undefined)).toBeNull();
    expect(() => decodeCursor("%%%")).toThrow(ApiError);
    expect(() => decodeCursor(btoa(JSON.stringify({ a: 1 })))).toThrow(ApiError);
  });

  it("uses the extra row only as a has-more signal", () => {
    const rows = [1, 2, 3].map((n) => ({ id: `id${n}`, created_at: `t${n}` }));
    const page = toPage(rows, 2, (r) => r.id);
    expect(page.items).toEqual(["id1", "id2"]);
    expect(decodeCursor(page.nextCursor ?? "")).toEqual({ createdAt: "t2", id: "id2" });
    expect(toPage(rows, 3, (r) => r.id).nextCursor).toBeNull();
  });
});

describe("ticket ids", () => {
  it("are deterministic per order and seat", async () => {
    const a = await ticketIdFor("ord_1", "A-1-1");
    expect(a).toMatch(/^tkt_[0-9a-f]{32}$/);
    expect(await ticketIdFor("ord_1", "A-1-1")).toBe(a);
    expect(await ticketIdFor("ord_1", "A-1-2")).not.toBe(a);
    expect(ticketObjectKey("evt_1", "ord_1", a)).toBe(`tickets/evt_1/ord_1/${a}.json`);
  });
});
