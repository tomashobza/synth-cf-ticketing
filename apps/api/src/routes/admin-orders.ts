import { ListQuerySchema, ORDER_STATUSES, RefundOrderSchema } from "@cf-ticketing/shared";
import { Hono } from "hono";
import * as v from "valibot";
import { getEvent } from "../db/events.ts";
import { getOrder, getOrderHistory, listOrders, markOrderRefunded } from "../db/orders.ts";
import { listTicketsForOrder, voidTicketsForOrder } from "../db/tickets.ts";
import { getVenue } from "../db/venues.ts";
import { requireRole } from "../http/auth.ts";
import { ApiError, conflict, notFound } from "../http/errors.ts";
import { errorFields, log } from "../http/log.ts";
import type { AppEnv } from "../http/types.ts";
import { parseBody, parseQuery, requireIdParam } from "../http/validate.ts";
import { inventory } from "../inventory/client.ts";
import { enqueueNotifications } from "../notify.ts";
import { paymentProvider } from "../payments/index.ts";

export const adminOrderRoutes = new Hono<AppEnv>();

adminOrderRoutes.use("*", requireRole("admin"));

const OrderListQuery = v.object({
  ...ListQuerySchema.entries,
  status: v.optional(v.picklist(ORDER_STATUSES)),
  eventId: v.optional(v.string()),
  email: v.optional(v.string()),
});

adminOrderRoutes.get("/", async (c) => {
  const query = parseQuery(c, OrderListQuery);
  const page = await listOrders(c.env.DB, query);
  return c.json({ orders: page.items, nextCursor: page.nextCursor });
});

async function workflowStatus(env: Env, orderId: string): Promise<string | null> {
  try {
    const instance = await env.CHECKOUT_WORKFLOW.get(orderId);
    return (await instance.status()).status;
  } catch (error) {
    log("warn", "workflow status unavailable", { orderId, ...errorFields(error) });
    return null;
  }
}

adminOrderRoutes.get("/:orderId", async (c) => {
  const orderId = requireIdParam(c, "orderId", "ord");
  const order = await getOrder(c.env.DB, orderId);
  if (!order) throw notFound("order");
  const [history, tickets, workflow] = await Promise.all([
    getOrderHistory(c.env.DB, orderId),
    listTicketsForOrder(c.env.DB, orderId),
    workflowStatus(c.env, orderId),
  ]);
  return c.json({
    order,
    history,
    tickets: tickets.map(({ r2Key: _key, ...t }) => t),
    workflow: { status: workflow },
  });
});

adminOrderRoutes.post("/:orderId/refund", async (c) => {
  const orderId = requireIdParam(c, "orderId", "ord");
  const { reason } = await parseBody(c, RefundOrderSchema);
  const order = await getOrder(c.env.DB, orderId);
  if (!order) throw notFound("order");
  if (order.status !== "confirmed") throw conflict("invalid_status", `order is ${order.status}`);

  if (order.chargeId && order.amountCents > 0) {
    const refund = await paymentProvider(c.env).refund({
      idempotencyKey: `refund:${orderId}`,
      chargeId: order.chargeId,
      amountCents: order.amountCents,
    });
    if (!refund.ok) {
      throw new ApiError(refund.retryable ? 503 : 502, "refund_failed", refund.message, {
        code: refund.code,
      });
    }
  }
  if (!(await markOrderRefunded(c.env.DB, orderId, reason))) {
    throw conflict("invalid_status", "order status changed concurrently");
  }
  await voidTicketsForOrder(c.env.DB, orderId);
  const event = await getEvent(c.env.DB, order.eventId);
  if (event?.status === "on_sale") {
    await inventory(c.env, order.eventId).releaseOrder(orderId);
  }
  if (event) {
    const venue = await getVenue(c.env.DB, event.venueId);
    await enqueueNotifications(c.env.NOTIFICATIONS, [
      {
        type: "order.refunded",
        messageId: `order.refunded:${orderId}`,
        email: order.email,
        customerName: order.customerName,
        orderId,
        event: {
          id: event.id,
          name: event.name,
          startsAt: event.startsAt,
          venueName: venue?.name ?? "",
        },
        amountCents: order.amountCents,
        currency: order.currency,
      },
    ]);
  }
  const updated = await getOrder(c.env.DB, orderId);
  return c.json({ order: updated });
});
