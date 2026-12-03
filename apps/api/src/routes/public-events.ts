import { CreateHoldSchema } from "@cf-ticketing/shared";
import { Hono } from "hono";
import { getListings, getPublicEvent } from "../cache/listings.ts";
import { notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/types.ts";
import { parseBody, requireIdParam } from "../http/validate.ts";
import { inventory, inventoryError } from "../inventory/client.ts";

export const publicEventRoutes = new Hono<AppEnv>();

async function requirePublicEvent(env: Env, eventId: string) {
  const { detail } = await getPublicEvent(env, eventId);
  if (!detail) throw notFound("event");
  return detail;
}

publicEventRoutes.get("/", async (c) => {
  const { events, cache } = await getListings(c.env);
  c.header("x-cache", cache);
  c.header("cache-control", "public, max-age=30");
  return c.json({ events });
});

publicEventRoutes.get("/:eventId", async (c) => {
  const eventId = requireIdParam(c, "eventId", "evt");
  const { detail, cache } = await getPublicEvent(c.env, eventId);
  if (!detail) throw notFound("event");
  c.header("x-cache", cache);
  return c.json(detail);
});

publicEventRoutes.get("/:eventId/availability", async (c) => {
  const eventId = requireIdParam(c, "eventId", "evt");
  await requirePublicEvent(c.env, eventId);
  const result = await inventory(c.env, eventId).availability();
  if (!result.ok) throw inventoryError(result);
  c.header("cache-control", "no-store");
  return c.json(result.availability);
});

publicEventRoutes.post("/:eventId/holds", async (c) => {
  const eventId = requireIdParam(c, "eventId", "evt");
  const input = await parseBody(c, CreateHoldSchema);
  await requirePublicEvent(c.env, eventId);
  const ttlMs = Number(c.env.HOLD_TTL_SECONDS) * 1000;
  const result = await inventory(c.env, eventId).hold(input.seatIds, ttlMs);
  if (!result.ok) throw inventoryError(result);
  return c.json({ hold: result.hold }, 201);
});

publicEventRoutes.get("/:eventId/holds/:holdId", async (c) => {
  const eventId = requireIdParam(c, "eventId", "evt");
  const holdId = requireIdParam(c, "holdId", "hld");
  const result = await inventory(c.env, eventId).getHold(holdId);
  if (!result.ok) throw inventoryError(result);
  return c.json({ hold: result.hold });
});

publicEventRoutes.delete("/:eventId/holds/:holdId", async (c) => {
  const eventId = requireIdParam(c, "eventId", "evt");
  const holdId = requireIdParam(c, "holdId", "hld");
  const result = await inventory(c.env, eventId).releaseHold(holdId);
  if (!result.ok) throw inventoryError(result);
  return c.json({ hold: result.hold });
});
