import {
  CreateEventSchema,
  EVENT_STATUSES,
  ListQuerySchema,
  type NotificationMessage,
  type TicketedEvent,
  UpdateEventSchema,
  type Venue,
} from "@cf-ticketing/shared";
import { Hono } from "hono";
import * as v from "valibot";
import { invalidateEvent } from "../cache/listings.ts";
import {
  getEvent,
  insertEvent,
  listEvents,
  transitionEventStatus,
  updateEvent,
} from "../db/events.ts";
import { listConfirmedOrdersForEvent } from "../db/orders.ts";
import { getVenue } from "../db/venues.ts";
import { checkPriceTiers, inventorySeats } from "../events/pricing.ts";
import { requireRole } from "../http/auth.ts";
import { ApiError, conflict, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/types.ts";
import { parseBody, parseQuery, requireIdParam } from "../http/validate.ts";
import { inventory, inventoryError } from "../inventory/client.ts";
import { enqueueNotifications } from "../notify.ts";

export const adminEventRoutes = new Hono<AppEnv>();

adminEventRoutes.use("*", requireRole("admin"));

async function loadEventWithVenue(
  env: Env,
  eventId: string,
): Promise<{ event: TicketedEvent; venue: Venue }> {
  const event = await getEvent(env.DB, eventId);
  if (!event) throw notFound("event");
  const venue = await getVenue(env.DB, event.venueId);
  if (!venue) throw notFound("venue");
  return { event, venue };
}

async function configureInventory(env: Env, event: TicketedEvent, venue: Venue, onSale: boolean) {
  const result = await inventory(env, event.id).configure({
    eventId: event.id,
    seats: inventorySeats(venue.layout, event.priceTiers),
    maxSeatsPerHold: event.maxSeatsPerOrder,
    onSale,
  });
  if (!result.ok) throw inventoryError(result);
}

adminEventRoutes.post("/", async (c) => {
  const input = await parseBody(c, CreateEventSchema);
  const venue = await getVenue(c.env.DB, input.venueId);
  if (!venue) throw new ApiError(422, "unknown_venue", "venue does not exist");
  checkPriceTiers(venue.layout, input.priceTiers);
  const event = await insertEvent(c.env.DB, input);
  return c.json({ event }, 201);
});

const EventListQuery = v.object({
  ...ListQuerySchema.entries,
  status: v.optional(v.picklist(EVENT_STATUSES)),
  venueId: v.optional(v.string()),
});

adminEventRoutes.get("/", async (c) => {
  const query = parseQuery(c, EventListQuery);
  const page = await listEvents(c.env.DB, query);
  return c.json({ events: page.items, nextCursor: page.nextCursor });
});

adminEventRoutes.get("/:eventId", async (c) => {
  const { event, venue } = await loadEventWithVenue(c.env, requireIdParam(c, "eventId", "evt"));
  let inventoryCounts = null;
  if (event.status !== "draft") {
    const result = await inventory(c.env, event.id).availability();
    if (result.ok) inventoryCounts = result.availability.counts;
  }
  return c.json({
    event,
    venue: { id: venue.id, name: venue.name, capacity: venue.capacity },
    inventory: inventoryCounts,
  });
});

adminEventRoutes.patch("/:eventId", async (c) => {
  const eventId = requireIdParam(c, "eventId", "evt");
  const patch = await parseBody(c, UpdateEventSchema);
  const { event, venue } = await loadEventWithVenue(c.env, eventId);
  if (event.status === "cancelled")
    throw conflict("event_cancelled", "cancelled events cannot be edited");
  const startsAt = patch.startsAt ?? event.startsAt;
  const endsAt = patch.endsAt ?? event.endsAt;
  if (Date.parse(endsAt) <= Date.parse(startsAt)) {
    throw new ApiError(422, "validation_failed", "request validation failed", {
      errors: [{ path: "endsAt", message: "endsAt must be after startsAt" }],
    });
  }
  if (patch.priceTiers) checkPriceTiers(venue.layout, patch.priceTiers);
  const updated = await updateEvent(c.env.DB, eventId, patch);
  if (!updated) throw notFound("event");
  if (updated.status === "on_sale" && (patch.priceTiers || patch.maxSeatsPerOrder)) {
    await configureInventory(c.env, updated, venue, true);
  }
  await invalidateEvent(c.env, eventId);
  return c.json({ event: updated });
});

adminEventRoutes.post("/:eventId/publish", async (c) => {
  const { event, venue } = await loadEventWithVenue(c.env, requireIdParam(c, "eventId", "evt"));
  if (event.status !== "draft") throw conflict("invalid_status", `event is ${event.status}`);
  if (Date.parse(event.endsAt) <= Date.now())
    throw conflict("event_in_past", "event has already ended");
  checkPriceTiers(venue.layout, event.priceTiers);
  // note: inventory first, so a crash between the two leaves a draft that can simply be re-published
  await configureInventory(c.env, event, venue, true);
  const published = await transitionEventStatus(c.env.DB, event.id, ["draft"], "on_sale");
  if (!published) throw conflict("invalid_status", "event status changed concurrently");
  await invalidateEvent(c.env, event.id);
  return c.json({ event: published });
});

adminEventRoutes.post("/:eventId/cancel", async (c) => {
  const { event, venue } = await loadEventWithVenue(c.env, requireIdParam(c, "eventId", "evt"));
  const cancelled = await transitionEventStatus(
    c.env.DB,
    event.id,
    ["draft", "on_sale"],
    "cancelled",
  );
  if (!cancelled) throw conflict("invalid_status", `event is ${event.status}`);
  if (event.status === "on_sale") {
    const result = await inventory(c.env, event.id).setOnSale(false);
    if (!result.ok && result.reason !== "not_configured") throw inventoryError(result);
  }
  await invalidateEvent(c.env, event.id);
  const orders = await listConfirmedOrdersForEvent(c.env.DB, event.id);
  const messages: NotificationMessage[] = orders.map((order) => ({
    type: "event.cancelled",
    messageId: `event.cancelled:${event.id}:${order.id}`,
    email: order.email,
    customerName: order.customerName,
    orderId: order.id,
    event: { id: event.id, name: event.name, startsAt: event.startsAt, venueName: venue.name },
  }));
  await enqueueNotifications(c.env.NOTIFICATIONS, messages);
  return c.json({ event: cancelled, notifiedOrders: orders.length });
});
