import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { inventorySeats } from "../../src/events/pricing.ts";
import type { EventInventory } from "../../src/inventory/event-inventory.ts";
import { smallLayout } from "./helpers.ts";

const MINUTE = 60_000;
let counter = 0;

async function freshInventory(opts: { onSale?: boolean; maxSeatsPerHold?: number } = {}) {
  const eventId = `evt_${(++counter).toString(16).padStart(32, "0")}`;
  const stub = env.EVENT_INVENTORY.get(env.EVENT_INVENTORY.idFromName(eventId));
  const result = await stub.configure({
    eventId,
    seats: inventorySeats(smallLayout, { FLOOR: 4500, BAL: 2500 }),
    maxSeatsPerHold: opts.maxSeatsPerHold ?? 6,
    onSale: opts.onSale ?? true,
  });
  expect(result).toEqual({ ok: true, seatCount: 16 });
  return { eventId, stub };
}

describe("EventInventory", () => {
  it("reports availability for every seat", async () => {
    const { stub, eventId } = await freshInventory();
    const result = await stub.availability();
    if (!result.ok) throw new Error(result.reason);
    expect(result.availability.eventId).toBe(eventId);
    expect(result.availability.counts).toEqual({ available: 16, held: 0, sold: 0 });
    expect(result.availability.seats[0]).toMatchObject({ seatId: "BAL-1-1", priceCents: 2500 });
  });

  it("refuses to operate before configuration", async () => {
    const stub = env.EVENT_INVENTORY.get(env.EVENT_INVENTORY.idFromName("never-configured"));
    expect(await stub.availability()).toEqual({ ok: false, reason: "not_configured" });
    expect(await stub.hold(["FLOOR-A-1"], MINUTE)).toEqual({ ok: false, reason: "not_configured" });
  });

  it("holds seats and prices them", async () => {
    const { stub } = await freshInventory();
    const result = await stub.hold(["FLOOR-A-1", "FLOOR-A-2", "BAL-1-4"], 10 * MINUTE);
    if (!result.ok) throw new Error(result.reason);
    expect(result.hold).toMatchObject({
      status: "active",
      amountCents: 11500,
      seatIds: ["BAL-1-4", "FLOOR-A-1", "FLOOR-A-2"],
      orderId: null,
    });
    const avail = await stub.availability();
    if (!avail.ok) throw new Error(avail.reason);
    expect(avail.availability.counts).toEqual({ available: 13, held: 3, sold: 0 });
  });

  it("rejects overlapping holds and reports the conflicting seats", async () => {
    const { stub } = await freshInventory();
    expect((await stub.hold(["FLOOR-A-1", "FLOOR-A-2"], MINUTE)).ok).toBe(true);
    expect(await stub.hold(["FLOOR-A-2", "FLOOR-A-3"], MINUTE)).toEqual({
      ok: false,
      reason: "seats_unavailable",
      seatIds: ["FLOOR-A-2"],
    });
  });

  it("rejects unknown seats and oversized holds", async () => {
    const { stub } = await freshInventory({ maxSeatsPerHold: 2 });
    expect(await stub.hold(["FLOOR-Z-1"], MINUTE)).toEqual({
      ok: false,
      reason: "unknown_seats",
      seatIds: ["FLOOR-Z-1"],
    });
    expect(await stub.hold(["FLOOR-A-1", "FLOOR-A-2", "FLOOR-A-3"], MINUTE)).toEqual({
      ok: false,
      reason: "too_many_seats",
      max: 2,
    });
  });

  it("never double-books under concurrent holds", async () => {
    const { stub } = await freshInventory();
    // 30 buyers race for overlapping pairs of seats in row A
    const attempts = Array.from({ length: 30 }, (_, i) => {
      const first = (i % 5) + 1;
      return stub.hold([`FLOOR-A-${first}`, `FLOOR-A-${first + 1}`], MINUTE);
    });
    const results = await Promise.all(attempts);
    const winners = results.flatMap((r) => (r.ok ? [r.hold] : []));
    const seats = winners.flatMap((h) => h.seatIds);
    expect(new Set(seats).size).toBe(seats.length);
    expect(winners.length).toBeGreaterThanOrEqual(1);
    expect(winners.length).toBeLessThanOrEqual(3);
    for (const r of results) if (!r.ok) expect(r.reason).toBe("seats_unavailable");
    const avail = await stub.availability();
    if (!avail.ok) throw new Error(avail.reason);
    expect(avail.availability.counts.held).toBe(seats.length);
  });

  it("rejects holds when sales are closed", async () => {
    const { stub } = await freshInventory({ onSale: false });
    expect(await stub.hold(["FLOOR-A-1"], MINUTE)).toEqual({ ok: false, reason: "not_on_sale" });
    await stub.setOnSale(true);
    expect((await stub.hold(["FLOOR-A-1"], MINUTE)).ok).toBe(true);
  });

  it("releases holds back to sale", async () => {
    const { stub } = await freshInventory();
    const held = await stub.hold(["BAL-1-1"], MINUTE);
    if (!held.ok) throw new Error(held.reason);
    const released = await stub.releaseHold(held.hold.holdId);
    expect(released.ok && released.hold.status).toBe("released");
    expect(await stub.releaseHold(held.hold.holdId)).toEqual({
      ok: false,
      reason: "hold_not_active",
      status: "released",
    });
    expect((await stub.hold(["BAL-1-1"], MINUTE)).ok).toBe(true);
  });

  it("expires holds through the alarm without any further requests", async () => {
    const { stub } = await freshInventory();
    const held = await stub.hold(["FLOOR-B-1", "FLOOR-B-2"], 50);
    if (!held.ok) throw new Error(held.reason);
    const rawStatus = () =>
      runInDurableObject(
        stub,
        (_i: EventInventory, state) =>
          state.storage.sql
            .exec<{ status: string }>(
              "SELECT status FROM holds WHERE hold_id = ?",
              held.hold.holdId,
            )
            .one().status,
      );
    expect(await rawStatus()).toBe("active");
    await vi.waitFor(async () => expect(await rawStatus()).toBe("expired"), {
      timeout: 3000,
      interval: 50,
    });
    // the alarm handler found nothing else pending, so it must not have rescheduled itself
    expect(
      await runInDurableObject(stub, (_i: EventInventory, state) => state.storage.getAlarm()),
    ).toBeNull();
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    expect((await stub.hold(["FLOOR-B-1"], MINUTE)).ok).toBe(true);
  });

  it("keeps the alarm pointed at the earliest deadline", async () => {
    const { stub } = await freshInventory();
    await stub.hold(["FLOOR-A-1"], 30 * MINUTE);
    await stub.hold(["FLOOR-A-2"], 5 * MINUTE);
    const alarm = await runInDurableObject(stub, (_i: EventInventory, state) =>
      state.storage.getAlarm(),
    );
    expect(alarm).not.toBeNull();
    expect(alarm ?? 0).toBeLessThanOrEqual(Date.now() + 5 * MINUTE);
  });

  it("expires only due holds", async () => {
    const { stub } = await freshInventory();
    const short = await stub.hold(["FLOOR-A-1"], MINUTE);
    const long = await stub.hold(["FLOOR-A-2"], 60 * MINUTE);
    if (!short.ok || !long.ok) throw new Error("hold failed");
    const expired = await runInDurableObject(stub, (instance: EventInventory) =>
      instance.expireDue(Date.now() + 2 * MINUTE),
    );
    expect(expired).toEqual([short.hold.holdId]);
  });

  it("walks a hold through reserve and confirm idempotently", async () => {
    const { stub } = await freshInventory();
    const held = await stub.hold(["FLOOR-A-3", "FLOOR-A-4"], MINUTE);
    if (!held.ok) throw new Error(held.reason);
    const { holdId } = held.hold;

    const reserved = await stub.reserveHold(holdId, "ord_1", 30 * MINUTE);
    expect(reserved.ok && reserved.hold.status).toBe("reserved");
    expect(reserved.ok && Date.parse(reserved.hold.expiresAt)).toBeGreaterThan(
      Date.now() + 20 * MINUTE,
    );
    expect((await stub.reserveHold(holdId, "ord_1", 30 * MINUTE)).ok).toBe(true);
    expect(await stub.reserveHold(holdId, "ord_2", 30 * MINUTE)).toEqual({
      ok: false,
      reason: "hold_owned_by_other_order",
    });
    expect(await stub.releaseHold(holdId)).toEqual({
      ok: false,
      reason: "hold_not_active",
      status: "reserved",
    });

    const confirmed = await stub.confirmHold(holdId, "ord_1");
    expect(confirmed.ok && confirmed.hold.status).toBe("confirmed");
    expect((await stub.confirmHold(holdId, "ord_1")).ok).toBe(true);
    expect(await stub.confirmHold(holdId, "ord_2")).toEqual({
      ok: false,
      reason: "hold_owned_by_other_order",
    });

    const avail = await stub.availability();
    if (!avail.ok) throw new Error(avail.reason);
    expect(avail.availability.counts.sold).toBe(2);
  });

  it("cannot confirm a hold that was never reserved", async () => {
    const { stub } = await freshInventory();
    const held = await stub.hold(["FLOOR-A-5"], MINUTE);
    if (!held.ok) throw new Error(held.reason);
    expect(await stub.confirmHold(held.hold.holdId, "ord_1")).toEqual({
      ok: false,
      reason: "hold_not_active",
      status: "active",
    });
  });

  it("cannot reserve an expired hold", async () => {
    const { stub } = await freshInventory();
    const held = await stub.hold(["FLOOR-A-6"], 1);
    if (!held.ok) throw new Error(held.reason);
    await new Promise((r) => setTimeout(r, 5));
    expect(await stub.reserveHold(held.hold.holdId, "ord_1", MINUTE)).toEqual({
      ok: false,
      reason: "hold_not_active",
      status: "expired",
    });
  });

  it("releases sold seats when an order is refunded", async () => {
    const { stub } = await freshInventory();
    const held = await stub.hold(["BAL-1-2", "BAL-1-3"], MINUTE);
    if (!held.ok) throw new Error(held.reason);
    await stub.reserveHold(held.hold.holdId, "ord_9", MINUTE);
    await stub.confirmHold(held.hold.holdId, "ord_9");
    const released = await stub.releaseOrder("ord_9");
    expect(released).toEqual({ ok: true, releasedSeatIds: ["BAL-1-2", "BAL-1-3"] });
    expect(await stub.releaseOrder("ord_unknown")).toEqual({ ok: false, reason: "hold_not_found" });
    expect((await stub.hold(["BAL-1-2"], MINUTE)).ok).toBe(true);
  });

  it("reprices only seats that are still available", async () => {
    const { stub, eventId } = await freshInventory();
    const held = await stub.hold(["FLOOR-A-1"], MINUTE);
    if (!held.ok) throw new Error(held.reason);
    await stub.configure({
      eventId,
      seats: inventorySeats(smallLayout, { FLOOR: 9900, BAL: 2500 }),
      maxSeatsPerHold: 6,
      onSale: true,
    });
    const avail = await stub.availability();
    if (!avail.ok) throw new Error(avail.reason);
    const price = (id: string) => avail.availability.seats.find((s) => s.seatId === id)?.priceCents;
    expect(price("FLOOR-A-1")).toBe(4500);
    expect(price("FLOOR-A-2")).toBe(9900);
    const hold = await stub.getHold(held.hold.holdId);
    expect(hold.ok && hold.hold.amountCents).toBe(4500);
  });

  it("refuses layout changes that would drop held seats", async () => {
    const { stub, eventId } = await freshInventory();
    await stub.hold(["BAL-1-1"], MINUTE);
    const withoutBalcony = { sections: smallLayout.sections.filter((s) => s.id !== "BAL") };
    expect(
      await stub.configure({
        eventId,
        seats: inventorySeats(withoutBalcony, { FLOOR: 4500 }),
        maxSeatsPerHold: 6,
        onSale: true,
      }),
    ).toEqual({ ok: false, reason: "layout_locked", seatIds: ["BAL-1-1"] });
  });
});
