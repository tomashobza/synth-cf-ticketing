import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import type { Currency, NotificationMessage, VenueLayout } from "@cf-ticketing/shared";
import { log } from "@cf-ticketing/shared";
import { getEvent } from "../db/events.ts";
import {
  getOrder,
  markConfirmedOrderFailed,
  markOrderConfirmed,
  markOrderFailed,
} from "../db/orders.ts";
import { voidTicketsForOrder } from "../db/tickets.ts";
import { getVenue } from "../db/venues.ts";
import { inventory } from "../inventory/client.ts";
import { enqueueNotifications } from "../notify.ts";
import { paymentProvider } from "../payments/index.ts";
import { reasonOf } from "./reasons.ts";
import { type IssuedTicket, issueTickets } from "./tickets.ts";

export interface CheckoutParams {
  orderId: string;
  eventId: string;
  holdId: string;
  paymentToken: string;
}

export type CheckoutOutcome =
  | { status: "confirmed"; chargeId: string | null; tickets: IssuedTicket[] }
  | { status: "failed"; reason: string; refunded: boolean }
  | { status: "skipped"; orderStatus: string };

interface OrderContext {
  orderId: string;
  status: string;
  email: string;
  customerName: string;
  amountCents: number;
  currency: Currency;
  items: { seatId: string; priceCents: number }[];
  event: { id: string; name: string; startsAt: string };
  venue: { name: string; address: string; layout: VenueLayout };
}

const PAYMENT_STEP = {
  retries: { limit: 5, delay: "2 seconds", backoff: "exponential" },
  timeout: "30 seconds",
} as const;

const SIDE_EFFECT_STEP = {
  retries: { limit: 5, delay: "1 second", backoff: "exponential" },
  timeout: "1 minute",
} as const;

/**
 * reserve seats -> charge -> confirm (DO + D1) -> issue tickets -> notify.
 * A failure before confirmation releases the seats (and refunds if money moved)
 * and marks the order failed; once confirmed, later steps only retry.
 */
export class CheckoutWorkflow extends WorkflowEntrypoint<Env, CheckoutParams> {
  override async run(
    event: Readonly<WorkflowEvent<CheckoutParams>>,
    step: WorkflowStep,
  ): Promise<CheckoutOutcome> {
    const { orderId, eventId, holdId, paymentToken } = event.payload;

    const order = await step.do("load order", SIDE_EFFECT_STEP, () =>
      this.loadContext(orderId, eventId),
    );
    if (order.status !== "pending") {
      return { status: "skipped", orderStatus: order.status };
    }

    try {
      await step.do("reserve seats", SIDE_EFFECT_STEP, async () => {
        const ttlMs = Number(this.env.CHECKOUT_HOLD_TTL_SECONDS) * 1000;
        const result = await inventory(this.env, eventId).reserveHold(holdId, orderId, ttlMs);
        if (!result.ok) throw new NonRetryableError(`reserve_failed:${result.reason}`);
        return result.hold.expiresAt;
      });
    } catch (error) {
      return this.fail(step, order, reasonOf(error, "reserve_failed"), {
        chargeId: null,
        releaseSeats: false,
      });
    }

    let chargeId: string | null;
    try {
      chargeId = await step.do("charge payment", PAYMENT_STEP, async () => {
        if (order.amountCents === 0) return null;
        const result = await paymentProvider(this.env).charge({
          idempotencyKey: `order:${orderId}`,
          amountCents: order.amountCents,
          currency: order.currency,
          paymentToken,
          description: `${order.event.name} (${order.items.length} seats)`,
        });
        if (result.ok) return result.chargeId;
        if (result.retryable) throw new Error(`payment_unavailable:${result.code}`);
        throw new NonRetryableError(`payment_declined:${result.code}`);
      });
    } catch (error) {
      return this.fail(step, order, reasonOf(error, "payment_failed"), {
        chargeId: null,
        releaseSeats: true,
      });
    }

    try {
      await step.do("confirm order", SIDE_EFFECT_STEP, async () => {
        const result = await inventory(this.env, eventId).confirmHold(holdId, orderId);
        if (!result.ok) throw new NonRetryableError(`confirm_failed:${result.reason}`);
        await markOrderConfirmed(this.env.DB, orderId, chargeId);
        const current = await getOrder(this.env.DB, orderId);
        if (current?.status !== "confirmed") {
          throw new NonRetryableError(`confirm_failed:order_${current?.status ?? "missing"}`);
        }
        return true;
      });
    } catch (error) {
      return this.fail(step, order, reasonOf(error, "confirm_failed"), {
        chargeId,
        releaseSeats: true,
      });
    }

    const tickets = await step.do("issue tickets", SIDE_EFFECT_STEP, () =>
      issueTickets(this.env, {
        orderId,
        customerName: order.customerName,
        email: order.email,
        currency: order.currency,
        items: order.items,
        event: order.event,
        venue: order.venue,
      }),
    );

    await step.do("enqueue confirmation", SIDE_EFFECT_STEP, async () => {
      const message: NotificationMessage = {
        type: "order.confirmed",
        messageId: `order.confirmed:${orderId}`,
        email: order.email,
        customerName: order.customerName,
        orderId,
        event: { ...order.event, venueName: order.venue.name },
        amountCents: order.amountCents,
        currency: order.currency,
        tickets: tickets.map((t) => ({
          ticketId: t.ticketId,
          seatLabel: t.seatLabel,
          qrPayload: t.qrPayload,
        })),
      };
      await enqueueNotifications(this.env.NOTIFICATIONS, [message]);
      return true;
    });

    return { status: "confirmed", chargeId, tickets };
  }

  private async loadContext(orderId: string, eventId: string): Promise<OrderContext> {
    const order = await getOrder(this.env.DB, orderId);
    if (!order || order.eventId !== eventId)
      throw new NonRetryableError(`order_not_found: ${orderId}`);
    const ev = await getEvent(this.env.DB, eventId);
    const venue = ev ? await getVenue(this.env.DB, ev.venueId) : null;
    if (!ev || !venue) throw new NonRetryableError(`event_not_found: ${eventId}`);
    return {
      orderId,
      status: order.status,
      email: order.email,
      customerName: order.customerName,
      amountCents: order.amountCents,
      currency: order.currency,
      items: order.items,
      event: { id: ev.id, name: ev.name, startsAt: ev.startsAt },
      venue: { name: venue.name, address: venue.address, layout: venue.layout },
    };
  }

  private async fail(
    step: WorkflowStep,
    order: OrderContext,
    reason: string,
    opts: { chargeId: string | null; releaseSeats: boolean },
  ): Promise<CheckoutOutcome> {
    log("warn", "checkout failed, compensating", { orderId: order.orderId, reason, ...opts });
    let refunded = false;
    if (opts.chargeId) {
      const chargeId = opts.chargeId;
      refunded = await step.do("refund payment", PAYMENT_STEP, async () => {
        const result = await paymentProvider(this.env).refund({
          idempotencyKey: `refund:${order.orderId}`,
          chargeId,
          amountCents: order.amountCents,
        });
        if (result.ok) return true;
        if (result.retryable) throw new Error(`refund_unavailable:${result.code}`);
        // note: a permanently failed refund needs a human; keep going so the seats are not stuck
        log("error", "refund failed permanently", { orderId: order.orderId, code: result.code });
        return false;
      });
    }
    if (opts.releaseSeats) {
      await step.do("release seats", SIDE_EFFECT_STEP, async () => {
        const result = await inventory(this.env, order.event.id).releaseOrder(order.orderId);
        // hold_not_found means the reservation never happened or already expired; nothing to release
        if (!result.ok && result.reason !== "hold_not_found") {
          throw new Error(`release_failed:${result.reason}`);
        }
        return result.ok ? result.releasedSeatIds : [];
      });
    }
    await step.do("mark order failed", SIDE_EFFECT_STEP, async () => {
      const db = this.env.DB;
      const changed =
        (await markOrderFailed(db, order.orderId, reason)) ||
        (await markConfirmedOrderFailed(db, order.orderId, reason));
      if (changed) await voidTicketsForOrder(db, order.orderId);
      return changed;
    });
    await step.do("enqueue failure notice", SIDE_EFFECT_STEP, async () => {
      await enqueueNotifications(this.env.NOTIFICATIONS, [
        {
          type: "order.failed",
          messageId: `order.failed:${order.orderId}`,
          email: order.email,
          customerName: order.customerName,
          orderId: order.orderId,
          event: { ...order.event, venueName: order.venue.name },
          reason,
        },
      ]);
      return true;
    });
    return { status: "failed", reason, refunded };
  }
}
