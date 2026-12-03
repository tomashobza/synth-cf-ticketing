import {
  createExecutionContext,
  createScheduledController,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import type { Order } from "@cf-ticketing/shared";
import { describe, expect, it } from "vitest";
import { reconcileStaleOrders, STALE_AFTER_MS } from "../../src/checkout/reconcile.ts";
import { insertOrder } from "../../src/db/orders.ts";
import worker from "../../src/index.ts";
import { admin, callJson, createPublishedEvent, holdSeats } from "./helpers.ts";

async function orphanedOrder(createdAt: Date) {
  const { event } = await createPublishedEvent();
  const { hold } = await holdSeats(event.id, ["FLOOR-A-1"]);
  const orderId = `ord_${crypto.randomUUID().replaceAll("-", "")}`;
  const stub = env.EVENT_INVENTORY.get(env.EVENT_INVENTORY.idFromName(event.id));
  await stub.reserveHold(hold.holdId, orderId, 60 * 60_000);
  // simulates an order whose workflow was never started
  await insertOrder(
    env.DB,
    {
      id: orderId,
      eventId: event.id,
      holdId: hold.holdId,
      email: "lost@example.com",
      customerName: "Lost",
      amountCents: 4500,
      currency: "EUR",
      items: [{ seatId: "FLOOR-A-1", priceCents: 4500 }],
    },
    createdAt,
  );
  return { event, orderId };
}

describe("stale order reconciliation", () => {
  it("fails abandoned orders and frees their seats", async () => {
    const { event, orderId } = await orphanedOrder(new Date(Date.now() - STALE_AFTER_MS - 60_000));
    const result = await reconcileStaleOrders(env);
    expect(result.failed).toContain(orderId);
    const { order } = await admin<{ order: Order }>(`/v1/admin/orders/${orderId}`);
    expect(order).toMatchObject({
      status: "failed",
      failureReason: "checkout_abandoned:workflow_missing",
    });
    const avail = await callJson<{ counts: Record<string, number> }>(
      `/v1/events/${event.id}/availability`,
    );
    expect(avail.counts).toMatchObject({ held: 0, sold: 0 });
  });

  it("leaves recent pending orders alone", async () => {
    const { orderId } = await orphanedOrder(new Date());
    const result = await reconcileStaleOrders(env);
    expect(result.failed).not.toContain(orderId);
  });

  it("runs from the cron trigger", async () => {
    const { orderId } = await orphanedOrder(new Date(Date.now() - 2 * STALE_AFTER_MS));
    const ctx = createExecutionContext();
    await worker.scheduled(
      createScheduledController({ cron: "*/5 * * * *", scheduledTime: Date.now() }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    const { order } = await admin<{ order: Order }>(`/v1/admin/orders/${orderId}`);
    expect(order.status).toBe("failed");
  });
});
