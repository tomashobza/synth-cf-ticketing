/**
 * Seeds demo venues and events through the running API.
 *
 * Usage: node scripts/seed.ts [--api http://localhost:8703/api]
 */
import path from "node:path";
import { parseArgs } from "node:util";
import { type CreateVenueInput, issueToken } from "@cf-ticketing/shared";
import { readDevVars } from "./dev-vars.ts";

const root = path.resolve(import.meta.dirname, "..");

export async function adminToken(): Promise<string> {
  const secret = readDevVars(path.join(root, "apps/api/.dev.vars")).API_TOKEN_SECRET;
  if (!secret)
    throw new Error("API_TOKEN_SECRET missing from apps/api/.dev.vars; run pnpm setup:dev");
  return issueToken(secret, { sub: "seed-script", role: "admin", ttlSeconds: 3600 });
}

export async function apiCall<T>(
  api: string,
  token: string,
  method: string,
  route: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${api}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status}: ${text}`);
  return JSON.parse(text) as T;
}

const theatre: CreateVenueInput["layout"] = {
  sections: [
    {
      id: "STALLS",
      name: "Stalls",
      rows: ["A", "B", "C", "D", "E", "F"].map((label) => ({ label, seats: 14 })),
    },
    {
      id: "CIRCLE",
      name: "Dress Circle",
      rows: ["A", "B", "C"].map((label) => ({ label, seats: 12 })),
    },
    {
      id: "BOX",
      name: "Boxes",
      rows: [
        { label: "L", seats: 4 },
        { label: "R", seats: 4 },
      ],
    },
  ],
};

const club: CreateVenueInput["layout"] = {
  sections: [
    {
      id: "FLOOR",
      name: "Floor",
      rows: ["1", "2", "3", "4"].map((label) => ({ label, seats: 10 })),
    },
  ],
};

function inDays(days: number, hour: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
}

export async function seed(api: string): Promise<{ eventIds: string[] }> {
  const token = await adminToken();
  type VenueRes = { venue: { id: string } };
  type EventRes = { event: { id: string } };
  const { venue: grand } = await apiCall<VenueRes>(api, token, "POST", "/v1/admin/venues", {
    name: "Grand Theatre",
    city: "Prague",
    address: "Ovocný trh 1",
    timezone: "Europe/Prague",
    layout: theatre,
  });
  const { venue: basement } = await apiCall<VenueRes>(api, token, "POST", "/v1/admin/venues", {
    name: "The Basement",
    city: "Berlin",
    address: "Oranienstraße 10",
    timezone: "Europe/Berlin",
    layout: club,
  });
  const drafts = [
    {
      venueId: grand.id,
      name: "The Marriage of Figaro",
      description: "Mozart's comic opera in four acts.",
      startsAt: inDays(14, 18),
      endsAt: inDays(14, 21),
      currency: "EUR",
      priceTiers: { STALLS: 8900, CIRCLE: 6500, BOX: 15000 },
      maxSeatsPerOrder: 6,
    },
    {
      venueId: basement.id,
      name: "Late Night Techno",
      description: "Four DJs, one long night.",
      startsAt: inDays(7, 22),
      endsAt: inDays(8, 4),
      currency: "EUR",
      priceTiers: { FLOOR: 2500 },
      maxSeatsPerOrder: 4,
    },
  ];
  const eventIds: string[] = [];
  for (const draft of drafts) {
    const { event } = await apiCall<EventRes>(api, token, "POST", "/v1/admin/events", draft);
    await apiCall(api, token, "POST", `/v1/admin/events/${event.id}/publish`);
    eventIds.push(event.id);
  }
  return { eventIds };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { api: { type: "string", default: "http://localhost:8703/api" } },
  });
  const { eventIds } = await seed(values.api);
  console.log(`seeded ${eventIds.length} events: ${eventIds.join(", ")}`);
}
