import {
  type CreateVenueInput,
  layoutCapacity,
  newId,
  type UpdateVenueInput,
  type Venue,
  type VenueLayout,
} from "@cf-ticketing/shared";
import { decodeCursor, type Page, toPage } from "./pagination.ts";

type VenueRow = {
  id: string;
  name: string;
  city: string;
  address: string;
  timezone: string;
  capacity: number;
  layout_json: string;
  created_at: string;
  updated_at: string;
};

function toVenue(row: VenueRow): Venue {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    address: row.address,
    timezone: row.timezone,
    capacity: row.capacity,
    layout: JSON.parse(row.layout_json) as VenueLayout,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function insertVenue(
  db: D1Database,
  input: CreateVenueInput,
  now = new Date(),
): Promise<Venue> {
  const ts = now.toISOString();
  const row: VenueRow = {
    id: newId("venue"),
    name: input.name,
    city: input.city,
    address: input.address,
    timezone: input.timezone,
    capacity: layoutCapacity(input.layout),
    layout_json: JSON.stringify(input.layout),
    created_at: ts,
    updated_at: ts,
  };
  await db
    .prepare(
      "INSERT INTO venues (id, name, city, address, timezone, capacity, layout_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      row.id,
      row.name,
      row.city,
      row.address,
      row.timezone,
      row.capacity,
      row.layout_json,
      ts,
      ts,
    )
    .run();
  return toVenue(row);
}

export async function getVenue(db: D1Database, id: string): Promise<Venue | null> {
  const row = await db.prepare("SELECT * FROM venues WHERE id = ?").bind(id).first<VenueRow>();
  return row ? toVenue(row) : null;
}

export async function listVenues(
  db: D1Database,
  opts: { limit: number; cursor?: string | undefined; city?: string | undefined },
): Promise<Page<Venue>> {
  const cursor = decodeCursor(opts.cursor);
  const where: string[] = [];
  const params: unknown[] = [];
  if (cursor) {
    where.push("(created_at, id) > (?, ?)");
    params.push(cursor.createdAt, cursor.id);
  }
  if (opts.city) {
    where.push("city = ?");
    params.push(opts.city);
  }
  const sql = `SELECT * FROM venues ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, id LIMIT ?`;
  const { results } = await db
    .prepare(sql)
    .bind(...params, opts.limit + 1)
    .all<VenueRow>();
  return toPage(results, opts.limit, toVenue);
}

export async function updateVenue(
  db: D1Database,
  id: string,
  patch: UpdateVenueInput,
  now = new Date(),
): Promise<Venue | null> {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const key of ["name", "city", "address", "timezone"] as const) {
    if (patch[key] !== undefined) {
      sets.push(`${key} = ?`);
      params.push(patch[key]);
    }
  }
  if (patch.layout) {
    sets.push("layout_json = ?", "capacity = ?");
    params.push(JSON.stringify(patch.layout), layoutCapacity(patch.layout));
  }
  sets.push("updated_at = ?");
  params.push(now.toISOString());
  const row = await db
    .prepare(`UPDATE venues SET ${sets.join(", ")} WHERE id = ? RETURNING *`)
    .bind(...params, id)
    .first<VenueRow>();
  return row ? toVenue(row) : null;
}

/** Events past draft have a seat map in their inventory, so the layout can't change under them. */
export async function venueHasPublishedEvents(db: D1Database, venueId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS found FROM events WHERE venue_id = ? AND status != 'draft' LIMIT 1")
    .bind(venueId)
    .first<{ found: number }>();
  return row !== null;
}
