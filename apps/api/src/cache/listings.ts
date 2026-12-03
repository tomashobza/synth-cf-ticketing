import type { EventSummary, TicketedEvent, Venue } from "@cf-ticketing/shared";
import { getEvent, listOnSaleSummaries } from "../db/events.ts";
import { getVenue } from "../db/venues.ts";

// note: bump the version whenever the cached JSON shape changes so old entries are ignored after deploy
const LISTING_KEY = "listings:v1:on_sale";
const eventKey = (id: string) => `event:v1:${id}`;

/** KV rejects expirationTtl below 60 seconds. */
const MIN_KV_TTL = 60;

export type CacheStatus = "HIT" | "MISS";

export interface PublicEventDetail {
  event: Omit<TicketedEvent, "createdAt" | "updatedAt">;
  venue: Pick<Venue, "id" | "name" | "city" | "address" | "timezone" | "layout">;
}

function ttl(env: Env): number {
  return Math.max(MIN_KV_TTL, Number(env.LISTING_CACHE_TTL_SECONDS) || MIN_KV_TTL);
}

export async function getListings(
  env: Env,
): Promise<{ events: EventSummary[]; cache: CacheStatus }> {
  const cached = await env.LISTINGS_CACHE.get<EventSummary[]>(LISTING_KEY, "json");
  if (cached) return { events: cached, cache: "HIT" };
  const events = await listOnSaleSummaries(env.DB);
  await env.LISTINGS_CACHE.put(LISTING_KEY, JSON.stringify(events), { expirationTtl: ttl(env) });
  return { events, cache: "MISS" };
}

/** Only on-sale and cancelled events are public; drafts resolve to null. */
export async function getPublicEvent(
  env: Env,
  id: string,
): Promise<{ detail: PublicEventDetail | null; cache: CacheStatus }> {
  const cached = await env.LISTINGS_CACHE.get<PublicEventDetail>(eventKey(id), "json");
  if (cached) return { detail: cached, cache: "HIT" };
  const event = await getEvent(env.DB, id);
  if (!event || event.status === "draft") return { detail: null, cache: "MISS" };
  const venue = await getVenue(env.DB, event.venueId);
  if (!venue) return { detail: null, cache: "MISS" };
  const { createdAt: _c, updatedAt: _u, ...publicEvent } = event;
  const detail: PublicEventDetail = {
    event: publicEvent,
    venue: {
      id: venue.id,
      name: venue.name,
      city: venue.city,
      address: venue.address,
      timezone: venue.timezone,
      layout: venue.layout,
    },
  };
  await env.LISTINGS_CACHE.put(eventKey(id), JSON.stringify(detail), { expirationTtl: ttl(env) });
  return { detail, cache: "MISS" };
}

export async function invalidateEvent(env: Env, eventId: string): Promise<void> {
  await Promise.all([
    env.LISTINGS_CACHE.delete(LISTING_KEY),
    env.LISTINGS_CACHE.delete(eventKey(eventId)),
  ]);
}

export async function invalidateEvents(env: Env, eventIds: string[]): Promise<void> {
  await Promise.all([
    env.LISTINGS_CACHE.delete(LISTING_KEY),
    ...eventIds.map((id) => env.LISTINGS_CACHE.delete(eventKey(id))),
  ]);
}
