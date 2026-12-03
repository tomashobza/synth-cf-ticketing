import type { WorkflowIntrospector } from "cloudflare:test";
import { env, introspectWorkflow } from "cloudflare:test";
import type { Order, Ticket, TicketDocument } from "@cf-ticketing/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { admin, callJson, createPublishedEvent, holdSeats, tokenFor } from "./helpers.ts";

let workflows: WorkflowIntrospector;

beforeEach(async () => {
  workflows = await introspectWorkflow(env.CHECKOUT_WORKFLOW);
  await workflows.modifyAll(async (m) => {
    await m.disableRetryDelays();
  });
});

afterEach(async () => {
  await workflows.dispose();
});

async function startCheckout(
  opts: { seats?: string[]; paymentToken?: string; email?: string } = {},
) {
  const { event, venue } = await createPublishedEvent();
  const seats = opts.seats ?? ["FLOOR-A-1", "FLOOR-A-2"];
  const { hold } = await holdSeats(event.id, seats);
  const res = await callJson<{ order: Order; orderToken: string }>("/v1/orders", {
    body: {
      eventId: event.id,
      holdId: hold.holdId,
      email: opts.email ?? "Fan@Example.com",
      customerName: "Ada Fan",
      paymentToken: opts.paymentToken ?? "tok_visa",
    },
    expectStatus: 202,
  });
  const [instance] = await workflows.get();
  if (!instance) throw new Error("workflow instance was not created");
  return { event, venue, hold, order: res.order, orderToken: res.orderToken, instance };
}

async function availabilityCounts(eventId: string) {
  const res = await callJson<{ counts: Record<string, number> }>(
    `/v1/events/${eventId}/availability`,
  );
  return res.counts;
}

describe("checkout workflow", () => {
  it("confirms the order, sells the seats and issues tickets", async () => {
    const { event, hold, order, orderToken, instance } = await startCheckout();
    expect(order).toMatchObject({
      status: "pending",
      amountCents: 9000,
      currency: "EUR",
      email: "fan@example.com",
    });

    await instance.waitForStatus("complete");
    const output = (await instance.getOutput()) as { status: string; tickets: unknown[] };
    expect(output.status).toBe("confirmed");
    expect(output.tickets).toHaveLength(2);

    const { order: confirmed } = await callJson<{ order: Order }>(`/v1/orders/${order.id}`, {
      token: orderToken,
      expectStatus: 200,
    });
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.chargeId).toMatch(/^ch_/);
    expect(confirmed.items).toEqual([
      { seatId: "FLOOR-A-1", priceCents: 4500 },
      { seatId: "FLOOR-A-2", priceCents: 4500 },
    ]);
    expect(await availabilityCounts(event.id)).toEqual({ available: 14, held: 0, sold: 2 });

    const { hold: finalHold } = await callJson<{ hold: { status: string; orderId: string } }>(
      `/v1/events/${event.id}/holds/${hold.holdId}`,
    );
    expect(finalHold).toMatchObject({ status: "confirmed", orderId: order.id });

    const { tickets } = await callJson<{ tickets: Ticket[] }>(`/v1/orders/${order.id}/tickets`, {
      token: orderToken,
      expectStatus: 200,
    });
    expect(tickets.map((t) => t.seatId)).toEqual(["FLOOR-A-1", "FLOOR-A-2"]);
    expect(tickets.every((t) => t.status === "valid" && t.qrPayload.startsWith("TKT1."))).toBe(
      true,
    );

    const doc = await callJson<TicketDocument>(`/v1/orders/${order.id}/tickets/${tickets[0]?.id}`, {
      token: orderToken,
      expectStatus: 200,
    });
    expect(doc).toMatchObject({
      version: 1,
      orderId: order.id,
      seat: { id: "FLOOR-A-1", label: "Floor, Row A, Seat 1" },
      holder: { name: "Ada Fan", email: "fan@example.com" },
      priceCents: 4500,
      event: { id: event.id, venueName: "Roxy" },
    });
    const listed = await env.TICKETS.list({ prefix: `tickets/${event.id}/${order.id}/` });
    expect(listed.objects).toHaveLength(2);
  });

  it("records the order history", async () => {
    const { order, instance } = await startCheckout();
    await instance.waitForStatus("complete");
    const res = await admin<{ history: { status: string }[]; workflow: { status: string } }>(
      `/v1/admin/orders/${order.id}`,
      { expectStatus: 200 },
    );
    expect(res.history.map((h) => h.status)).toEqual(["pending", "confirmed"]);
    expect(res.workflow.status).toBe("complete");
  });

  it("fails and releases the seats when the card is declined", async () => {
    const { event, order, orderToken, instance } = await startCheckout({
      paymentToken: "tok_declined",
    });
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toEqual({
      status: "failed",
      reason: "payment_declined:card_declined",
      refunded: false,
    });
    const { order: failed } = await callJson<{ order: Order }>(`/v1/orders/${order.id}`, {
      token: orderToken,
    });
    expect(failed).toMatchObject({
      status: "failed",
      failureReason: "payment_declined:card_declined",
      chargeId: null,
    });
    expect(await availabilityCounts(event.id)).toEqual({ available: 16, held: 0, sold: 0 });
  });

  it("retries transient payment failures and then succeeds", async () => {
    const { order, instance } = await startCheckout({ paymentToken: "tok_flaky_2" });
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({ status: "confirmed" });
    expect(await env.FAKE_PAYMENTS.get(`attempts:order:${order.id}`)).toBe("3");
  });

  it("gives up after exhausting payment retries", async () => {
    const { event, order, instance } = await startCheckout({ paymentToken: "tok_unavailable" });
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({
      status: "failed",
      reason: "payment_unavailable:provider_unavailable",
    });
    const res = await admin<{ order: Order }>(`/v1/admin/orders/${order.id}`);
    expect(res.order.status).toBe("failed");
    expect(await availabilityCounts(event.id)).toMatchObject({ held: 0, sold: 0 });
  });

  it("fails without charging when the hold is gone before reservation", async () => {
    const { event, hold, order, instance } = await (async () => {
      const { event } = await createPublishedEvent();
      const { hold } = await holdSeats(event.id, ["BAL-1-1"]);
      await workflows.modifyAll(async (m) => {
        await m.mockStepError(
          { name: "reserve seats" },
          new Error("reserve_failed:hold_not_active"),
        );
      });
      const res = await callJson<{ order: Order }>("/v1/orders", {
        body: {
          eventId: event.id,
          holdId: hold.holdId,
          email: "a@b.co",
          customerName: "A",
          paymentToken: "tok_visa",
        },
        expectStatus: 202,
      });
      const [instance] = await workflows.get();
      if (!instance) throw new Error("no instance");
      return { event, hold, order: res.order, instance };
    })();
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({
      status: "failed",
      reason: "reserve_failed:hold_not_active",
    });
    expect(await env.FAKE_PAYMENTS.get(`charge:order:${order.id}`)).toBeNull();
    // reservation never happened, so the browsing hold is left to its own TTL
    const { hold: after } = await callJson<{ hold: { status: string } }>(
      `/v1/events/${event.id}/holds/${hold.holdId}`,
    );
    expect(after.status).toBe("active");
  });

  it("refunds and releases seats when confirmation fails after charging", async () => {
    const { event, order, instance } = await (async () => {
      const { event } = await createPublishedEvent();
      const { hold } = await holdSeats(event.id, ["FLOOR-B-5", "FLOOR-B-6"]);
      await workflows.modifyAll(async (m) => {
        await m.mockStepError(
          { name: "confirm order" },
          new Error("confirm_failed:d1_unavailable"),
          10,
        );
      });
      const res = await callJson<{ order: Order }>("/v1/orders", {
        body: {
          eventId: event.id,
          holdId: hold.holdId,
          email: "a@b.co",
          customerName: "A",
          paymentToken: "tok_visa",
        },
        expectStatus: 202,
      });
      const [instance] = await workflows.get();
      if (!instance) throw new Error("no instance");
      return { event, order: res.order, instance };
    })();
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toEqual({
      status: "failed",
      reason: "confirm_failed:d1_unavailable",
      refunded: true,
    });
    const charge = JSON.parse((await env.FAKE_PAYMENTS.get(`charge:order:${order.id}`)) ?? "{}");
    expect(charge).toMatchObject({ amountCents: 9000, refundedCents: 9000 });
    expect(await availabilityCounts(event.id)).toMatchObject({ held: 0, sold: 0 });
    const res = await admin<{ order: Order; history: { status: string }[] }>(
      `/v1/admin/orders/${order.id}`,
    );
    expect(res.order.status).toBe("failed");
    expect(res.history.map((h) => h.status)).toEqual(["pending", "failed"]);
  });

  it("issues free tickets without touching the payment provider", async () => {
    const { event } = await createPublishedEvent({ priceTiers: { FLOOR: 0, BAL: 0 } });
    const { hold } = await holdSeats(event.id, ["FLOOR-A-1"]);
    await callJson("/v1/orders", {
      body: {
        eventId: event.id,
        holdId: hold.holdId,
        email: "a@b.co",
        customerName: "A",
        paymentToken: "tok_none",
      },
      expectStatus: 202,
    });
    const [instance] = await workflows.get();
    await instance?.waitForStatus("complete");
    expect(await instance?.getOutput()).toMatchObject({ status: "confirmed", chargeId: null });
  });
});

describe("order creation", () => {
  it("rejects a second order for the same hold", async () => {
    const { event, hold } = await startCheckout();
    const res = await callJson<{ error: { code: string } }>("/v1/orders", {
      body: {
        eventId: event.id,
        holdId: hold.holdId,
        email: "b@b.co",
        customerName: "B",
        paymentToken: "tok_visa",
      },
      expectStatus: 409,
    });
    expect(["hold_already_used", "hold_not_active"]).toContain(res.error.code);
  });

  it("rejects unknown holds and validates the body", async () => {
    const { event } = await createPublishedEvent();
    await callJson("/v1/orders", {
      body: {
        eventId: event.id,
        holdId: `hld_${"0".repeat(32)}`,
        email: "a@b.co",
        customerName: "A",
        paymentToken: "tok_visa",
      },
      expectStatus: 404,
    });
    await callJson("/v1/orders", {
      body: {
        eventId: event.id,
        holdId: "x",
        email: "not-an-email",
        customerName: "",
        paymentToken: "",
      },
      expectStatus: 422,
    });
  });

  it("protects orders behind the order token", async () => {
    const { order } = await startCheckout();
    await callJson(`/v1/orders/${order.id}`, { expectStatus: 401 });
    const otherToken = await tokenFor("customer", `ord_${"9".repeat(32)}`);
    await callJson(`/v1/orders/${order.id}`, { token: otherToken, expectStatus: 403 });
    await callJson(`/v1/orders/${order.id}`, {
      token: await tokenFor("scanner"),
      expectStatus: 403,
    });
    await admin(`/v1/orders/${order.id}`, { expectStatus: 200 });
  });
});

describe("refunds", () => {
  it("refunds a confirmed order, voids tickets and frees seats", async () => {
    const { event, order, instance } = await startCheckout();
    await instance.waitForStatus("complete");
    const { order: refunded } = await admin<{ order: Order }>(
      `/v1/admin/orders/${order.id}/refund`,
      {
        body: { reason: "customer_request" },
        expectStatus: 200,
      },
    );
    expect(refunded).toMatchObject({ status: "refunded", failureReason: "customer_request" });
    const detail = await admin<{ tickets: Ticket[]; history: { status: string }[] }>(
      `/v1/admin/orders/${order.id}`,
    );
    expect(detail.tickets.every((t) => t.status === "void")).toBe(true);
    expect(detail.history.map((h) => h.status)).toEqual(["pending", "confirmed", "refunded"]);
    expect(await availabilityCounts(event.id)).toEqual({ available: 16, held: 0, sold: 0 });
    await admin(`/v1/admin/orders/${order.id}/refund`, { body: {}, expectStatus: 409 });
  });

  it("lists orders by event and status", async () => {
    const { event, order, instance } = await startCheckout();
    await instance.waitForStatus("complete");
    const { orders } = await admin<{ orders: Order[] }>(
      `/v1/admin/orders?eventId=${event.id}&status=confirmed`,
      {
        expectStatus: 200,
      },
    );
    expect(orders.map((o) => o.id)).toEqual([order.id]);
  });

  it("counts confirmed orders when the event is cancelled", async () => {
    const { event, instance } = await startCheckout();
    await instance.waitForStatus("complete");
    const res = await admin<{ notifiedOrders: number }>(`/v1/admin/events/${event.id}/cancel`, {
      method: "POST",
      expectStatus: 200,
    });
    expect(res.notifiedOrders).toBe(1);
  });
});
