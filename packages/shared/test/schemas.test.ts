import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { isId, newId } from "../src/ids.ts";
import { NotificationMessageSchema } from "../src/messages.ts";
import { formatMoney, sumCents } from "../src/money.ts";
import {
  CreateEventSchema,
  CreateHoldSchema,
  CreateOrderSchema,
  CreateVenueSchema,
  ListQuerySchema,
  UpdateEventSchema,
} from "../src/schemas.ts";
import { formatIssues } from "../src/validation.ts";

const venueId = `ven_${"a".repeat(32)}`;

describe("CreateVenueSchema", () => {
  it("accepts a valid venue and trims strings", () => {
    const out = v.parse(CreateVenueSchema, {
      name: "  Lucerna  ",
      city: "Prague",
      address: "Vodičkova 36",
      timezone: "Europe/Prague",
      layout: { sections: [{ id: "A", name: "Stalls", rows: [{ label: "1", seats: 10 }] }] },
    });
    expect(out.name).toBe("Lucerna");
  });

  it("rejects unknown time zones", () => {
    const result = v.safeParse(CreateVenueSchema, {
      name: "X",
      city: "Y",
      address: "Z",
      timezone: "Mars/Olympus",
      layout: { sections: [{ id: "A", name: "A", rows: [{ label: "1", seats: 1 }] }] },
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(formatIssues(result.issues)[0]?.path).toBe("timezone");
  });
});

describe("CreateEventSchema", () => {
  const base = {
    venueId,
    name: "Concert",
    startsAt: "2026-09-01T19:00:00Z",
    endsAt: "2026-09-01T22:00:00Z",
    currency: "EUR",
    priceTiers: { A: 5000 },
  };

  it("fills defaults", () => {
    const out = v.parse(CreateEventSchema, base);
    expect(out.description).toBe("");
    expect(out.maxSeatsPerOrder).toBe(8);
  });

  it("requires endsAt after startsAt and reports the field", () => {
    const result = v.safeParse(CreateEventSchema, { ...base, endsAt: "2026-09-01T18:00:00Z" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(formatIssues(result.issues)).toEqual([
        { path: "endsAt", message: "endsAt must be after startsAt" },
      ]);
    }
  });

  it("rejects fractional prices and empty tiers", () => {
    expect(v.safeParse(CreateEventSchema, { ...base, priceTiers: { A: 10.5 } }).success).toBe(
      false,
    );
    expect(v.safeParse(CreateEventSchema, { ...base, priceTiers: {} }).success).toBe(false);
  });

  it("requires at least one field on update", () => {
    expect(v.safeParse(UpdateEventSchema, {}).success).toBe(false);
    expect(v.safeParse(UpdateEventSchema, { name: "New" }).success).toBe(true);
  });
});

describe("holds and orders", () => {
  it("rejects duplicate seats and oversize holds", () => {
    expect(v.safeParse(CreateHoldSchema, { seatIds: ["A-1-1", "A-1-1"] }).success).toBe(false);
    const many = Array.from({ length: 11 }, (_, i) => `A-1-${i + 1}`);
    expect(v.safeParse(CreateHoldSchema, { seatIds: many }).success).toBe(false);
    expect(v.safeParse(CreateHoldSchema, { seatIds: [] }).success).toBe(false);
  });

  it("normalises order emails", () => {
    const out = v.parse(CreateOrderSchema, {
      eventId: `evt_${"b".repeat(32)}`,
      holdId: `hld_${"c".repeat(32)}`,
      email: " Fan@Example.COM ",
      customerName: "Fan",
      paymentToken: "tok_visa",
    });
    expect(out.email).toBe("fan@example.com");
  });

  it("parses list query limits", () => {
    expect(v.parse(ListQuerySchema, {}).limit).toBe(20);
    expect(v.parse(ListQuerySchema, { limit: "5" }).limit).toBe(5);
    expect(v.safeParse(ListQuerySchema, { limit: "500" }).success).toBe(false);
    expect(v.safeParse(ListQuerySchema, { limit: "-1" }).success).toBe(false);
  });
});

describe("notification messages", () => {
  it("discriminates on type", () => {
    const msg = {
      type: "order.failed",
      messageId: "m1",
      email: "a@b.co",
      customerName: "A",
      orderId: "ord_1",
      event: { id: "evt_1", name: "E", startsAt: "2026-01-01T00:00:00Z", venueName: "V" },
      reason: "card_declined",
    };
    expect(v.parse(NotificationMessageSchema, msg).type).toBe("order.failed");
    expect(v.safeParse(NotificationMessageSchema, { ...msg, type: "order.unknown" }).success).toBe(
      false,
    );
  });
});

describe("ids and money", () => {
  it("generates prefixed ids", () => {
    const id = newId("order");
    expect(isId("order", id)).toBe(true);
    expect(isId("event", id)).toBe(false);
  });

  it("formats and sums cents", () => {
    expect(formatMoney(123456, "USD")).toBe("$1,234.56");
    expect(sumCents([100, 250])).toBe(350);
    expect(() => sumCents([1.5])).toThrow(RangeError);
    expect(() => sumCents([-1])).toThrow(RangeError);
  });
});
