import { CreateOrderSchema, issueToken, newId } from "@cf-ticketing/shared";
import { Hono } from "hono";
import { getEvent } from "../db/events.ts";
import { getOrder, insertOrder, markOrderFailed } from "../db/orders.ts";
import { getTicket, listTicketsForOrder } from "../db/tickets.ts";
import { assertOrderAccess } from "../http/auth.ts";
import { ApiError, conflict, notFound } from "../http/errors.ts";
import { errorFields, log } from "../http/log.ts";
import type { AppEnv } from "../http/types.ts";
import { parseBody, requireIdParam } from "../http/validate.ts";
import { inventory, inventoryError } from "../inventory/client.ts";

export const orderRoutes = new Hono<AppEnv>();

const ORDER_TOKEN_TTL_SECONDS = 90 * 86400;

orderRoutes.post("/", async (c) => {
  const input = await parseBody(c, CreateOrderSchema);
  const event = await getEvent(c.env.DB, input.eventId);
  if (!event || event.status === "draft") throw notFound("event");
  if (event.status !== "on_sale") throw conflict("event_not_on_sale", "event is not on sale");

  const holdResult = await inventory(c.env, event.id).getHold(input.holdId);
  if (!holdResult.ok) throw inventoryError(holdResult);
  const hold = holdResult.hold;
  if (hold.status !== "active") {
    throw conflict("hold_not_active", `hold is ${hold.status}`, { status: hold.status });
  }
  if (hold.seatIds.length > event.maxSeatsPerOrder) {
    throw new ApiError(422, "too_many_seats", `at most ${event.maxSeatsPerOrder} seats per order`);
  }

  const orderId = newId("order");
  const inserted = await insertOrder(c.env.DB, {
    id: orderId,
    eventId: event.id,
    holdId: hold.holdId,
    email: input.email,
    customerName: input.customerName,
    amountCents: hold.amountCents,
    currency: event.currency,
    items: hold.items,
  });
  if (!inserted.ok) throw conflict("hold_already_used", "an order already exists for this hold");

  try {
    await c.env.CHECKOUT_WORKFLOW.create({
      id: orderId,
      params: { orderId, eventId: event.id, holdId: hold.holdId, paymentToken: input.paymentToken },
    });
  } catch (error) {
    log("error", "failed to start checkout workflow", { orderId, ...errorFields(error) });
    await markOrderFailed(c.env.DB, orderId, "checkout_unavailable");
    throw new ApiError(
      503,
      "checkout_unavailable",
      "checkout is temporarily unavailable, try again",
    );
  }

  const orderToken = await issueToken(c.env.API_TOKEN_SECRET, {
    sub: orderId,
    role: "customer",
    ttlSeconds: ORDER_TOKEN_TTL_SECONDS,
  });
  c.header("location", `/v1/orders/${orderId}`);
  return c.json({ order: inserted.order, orderToken }, 202);
});

orderRoutes.get("/:orderId", async (c) => {
  const orderId = requireIdParam(c, "orderId", "ord");
  assertOrderAccess(c.get("auth"), orderId);
  const order = await getOrder(c.env.DB, orderId);
  if (!order) throw notFound("order");
  c.header("cache-control", "no-store");
  return c.json({ order });
});

orderRoutes.get("/:orderId/tickets", async (c) => {
  const orderId = requireIdParam(c, "orderId", "ord");
  assertOrderAccess(c.get("auth"), orderId);
  const tickets = await listTicketsForOrder(c.env.DB, orderId);
  return c.json({ tickets: tickets.map(({ r2Key: _key, ...ticket }) => ticket) });
});

orderRoutes.get("/:orderId/tickets/:ticketId", async (c) => {
  const orderId = requireIdParam(c, "orderId", "ord");
  const ticketId = requireIdParam(c, "ticketId", "tkt");
  assertOrderAccess(c.get("auth"), orderId);
  const ticket = await getTicket(c.env.DB, ticketId);
  if (!ticket || ticket.orderId !== orderId) throw notFound("ticket");
  const object = await c.env.TICKETS.get(ticket.r2Key);
  if (!object) throw notFound("ticket document");
  return new Response(object.body, {
    headers: {
      "content-type": "application/json",
      "cache-control": "private, no-store",
      etag: object.httpEtag,
    },
  });
});
