import { CreateVenueSchema, ListQuerySchema, UpdateVenueSchema } from "@cf-ticketing/shared";
import { Hono } from "hono";
import * as v from "valibot";
import {
  getVenue,
  insertVenue,
  listVenues,
  updateVenue,
  venueHasPublishedEvents,
} from "../db/venues.ts";
import { requireRole } from "../http/auth.ts";
import { conflict, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/types.ts";
import { parseBody, parseQuery, requireIdParam } from "../http/validate.ts";

export const adminVenueRoutes = new Hono<AppEnv>();

adminVenueRoutes.use("*", requireRole("admin"));

adminVenueRoutes.post("/", async (c) => {
  const input = await parseBody(c, CreateVenueSchema);
  const venue = await insertVenue(c.env.DB, input);
  return c.json({ venue }, 201);
});

const VenueListQuery = v.object({
  ...ListQuerySchema.entries,
  city: v.optional(v.pipe(v.string(), v.maxLength(80))),
});

adminVenueRoutes.get("/", async (c) => {
  const query = parseQuery(c, VenueListQuery);
  const page = await listVenues(c.env.DB, query);
  return c.json({ venues: page.items, nextCursor: page.nextCursor });
});

adminVenueRoutes.get("/:venueId", async (c) => {
  const venue = await getVenue(c.env.DB, requireIdParam(c, "venueId", "ven"));
  if (!venue) throw notFound("venue");
  return c.json({ venue });
});

adminVenueRoutes.patch("/:venueId", async (c) => {
  const venueId = requireIdParam(c, "venueId", "ven");
  const patch = await parseBody(c, UpdateVenueSchema);
  if (patch.layout && (await venueHasPublishedEvents(c.env.DB, venueId))) {
    throw conflict("venue_in_use", "layout cannot change while the venue has published events");
  }
  const venue = await updateVenue(c.env.DB, venueId, patch);
  if (!venue) throw notFound("venue");
  return c.json({ venue });
});
