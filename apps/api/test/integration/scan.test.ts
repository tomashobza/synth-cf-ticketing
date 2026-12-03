import { env, introspectWorkflow } from "cloudflare:test";
import { type Order, signTicketPayload, type Ticket } from "@cf-ticketing/shared";
import { describe, expect, it } from "vitest";
import { admin, callJson, createPublishedEvent, holdSeats, tokenFor } from "./helpers.ts";

async function purchasedTickets() {
  await using workflows = await introspectWorkflow(env.CHECKOUT_WORKFLOW);
  const { event } = await createPublishedEvent();
  const { hold } = await holdSeats(event.id, ["BAL-1-1", "BAL-1-2"]);
  const { order, orderToken } = await callJson<{ order: Order; orderToken: string }>("/v1/orders", {
    body: {
      eventId: event.id,
      holdId: hold.holdId,
      email: "g@x.io",
      customerName: "G",
      paymentToken: "tok_visa",
    },
    expectStatus: 202,
  });
  const [instance] = await workflows.get();
  await instance?.waitForStatus("complete");
  const { tickets } = await callJson<{ tickets: Ticket[] }>(`/v1/orders/${order.id}/tickets`, {
    token: orderToken,
  });
  return { event, order, tickets };
}

async function scan(qr: string, checkIn = true) {
  return callJson<{ result: string; admit: boolean; checkedInAt?: string }>("/v1/scan/verify", {
    token: await tokenFor("scanner"),
    body: { qr, checkIn },
    expectStatus: 200,
  });
}

describe("ticket scanning", () => {
  it("admits a ticket once", async () => {
    const { tickets } = await purchasedTickets();
    const qr = tickets[0]?.qrPayload ?? "";
    expect(await scan(qr, false)).toMatchObject({ result: "valid", admit: true });
    expect(await scan(qr)).toMatchObject({ result: "admitted", admit: true });
    const again = await scan(qr);
    expect(again).toMatchObject({ result: "already_checked_in", admit: false });
    expect(again.checkedInAt).toBeTruthy();
  });

  it("admits exactly one of two simultaneous scans", async () => {
    const { tickets } = await purchasedTickets();
    const qr = tickets[1]?.qrPayload ?? "";
    const results = await Promise.all([scan(qr), scan(qr), scan(qr)]);
    expect(results.filter((r) => r.result === "admitted")).toHaveLength(1);
  });

  it("rejects forged and foreign payloads", async () => {
    const { tickets, event } = await purchasedTickets();
    expect((await scan("TKT1.tkt_x.evt_y.bogus")).result).toBe("invalid_signature");
    const otherKey = await signTicketPayload("wrong-secret", tickets[0]?.id ?? "", event.id);
    expect((await scan(otherKey)).result).toBe("invalid_signature");
    const validButUnknown = await signTicketPayload(
      env.TICKET_SIGNING_SECRET,
      `tkt_${"0".repeat(32)}`,
      event.id,
    );
    expect((await scan(validButUnknown)).result).toBe("unknown_ticket");
  });

  it("refuses refunded tickets", async () => {
    const { order, tickets } = await purchasedTickets();
    await admin(`/v1/admin/orders/${order.id}/refund`, { body: {}, expectStatus: 200 });
    expect(await scan(tickets[0]?.qrPayload ?? "")).toMatchObject({ result: "void", admit: false });
  });

  it("refuses tickets for cancelled events", async () => {
    const { event, tickets } = await purchasedTickets();
    await admin(`/v1/admin/events/${event.id}/cancel`, { method: "POST", expectStatus: 200 });
    expect(await scan(tickets[0]?.qrPayload ?? "")).toMatchObject({
      result: "event_cancelled",
      admit: false,
    });
  });

  it("is limited to scanner and admin roles", async () => {
    await callJson("/v1/scan/verify", { body: { qr: "x" }, expectStatus: 401 });
    await callJson("/v1/scan/verify", {
      token: await tokenFor("customer", "ord_1"),
      body: { qr: "x" },
      expectStatus: 403,
    });
  });
});
