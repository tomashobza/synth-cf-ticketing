import {
  type CreateEventInput,
  type Currency,
  type EventStatus,
  type EventSummary,
  newId,
  type TicketedEvent,
  type UpdateEventInput,
} from "@cf-ticketing/shared";
import { decodeCursor, type Page, toPage } from "./pagination.ts";

type EventRow = {
  id: string;
  venue_id: string;
  name: string;
  description: string;
  starts_at: string;
  ends_at: string;
  currency: Currency;
  price_tiers_json: string;
  max_seats_per_order: number;
  status: EventStatus;
  created_at: string;
  updated_at: string;
};

function toEvent(row: EventRow): TicketedEvent {
  return {
    id: row.id,
    venueId: row.venue_id,
    name: row.name,
    description: row.description,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    currency: row.currency,
    priceTiers: JSON.parse(row.price_tiers_json) as Record<string, number>,
    maxSeatsPerOrder: row.max_seats_per_order,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const iso = (value: string) => new Date(value).toISOString();

export async function insertEvent(
  db: D1Database,
  input: CreateEventInput,
  now = new Date(),
): Promise<TicketedEvent> {
  const ts = now.toISOString();
  const row: EventRow = {
    id: newId("event"),
    venue_id: input.venueId,
    name: input.name,
    description: input.description,
    starts_at: iso(input.startsAt),
    ends_at: iso(input.endsAt),
    currency: input.currency,
    price_tiers_json: JSON.stringify(input.priceTiers),
    max_seats_per_order: input.maxSeatsPerOrder,
    status: "draft",
    created_at: ts,
    updated_at: ts,
  };
  await db
    .prepare(
      `INSERT INTO events (id, venue_id, name, description, starts_at, ends_at, currency, price_tiers_json,
        max_seats_per_order, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      row.id,
      row.venue_id,
      row.name,
      row.description,
      row.starts_at,
      row.ends_at,
      row.currency,
      row.price_tiers_json,
      row.max_seats_per_order,
      row.status,
      ts,
      ts,
    )
    .run();
  return toEvent(row);
}

export async function getEvent(db: D1Database, id: string): Promise<TicketedEvent | null> {
  const row = await db.prepare("SELECT * FROM events WHERE id = ?").bind(id).first<EventRow>();
  return row ? toEvent(row) : null;
}

export async function listEvents(
  db: D1Database,
  opts: {
    limit: number;
    cursor?: string | undefined;
    status?: EventStatus | undefined;
    venueId?: string | undefined;
  },
): Promise<Page<TicketedEvent>> {
  const cursor = decodeCursor(opts.cursor);
  const where: string[] = [];
  const params: unknown[] = [];
  if (cursor) {
    where.push("(created_at, id) > (?, ?)");
    params.push(cursor.createdAt, cursor.id);
  }
  if (opts.status) {
    where.push("status = ?");
    params.push(opts.status);
  }
  if (opts.venueId) {
    where.push("venue_id = ?");
    params.push(opts.venueId);
  }
  const { results } = await db
    .prepare(
      `SELECT * FROM events ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, id LIMIT ?`,
    )
    .bind(...params, opts.limit + 1)
    .all<EventRow>();
  return toPage(results, opts.limit, toEvent);
}

type SummaryRow = EventRow & { venue_name: string; venue_city: string };

/** Public listing: everything on sale that hasn't finished yet, soonest first. */
export async function listOnSaleSummaries(
  db: D1Database,
  now = new Date(),
): Promise<EventSummary[]> {
  const { results } = await db
    .prepare(
      `SELECT e.*, v.name AS venue_name, v.city AS venue_city
       FROM events e JOIN venues v ON v.id = e.venue_id
       WHERE e.status = 'on_sale' AND e.ends_at > ?
       ORDER BY e.starts_at, e.id
       LIMIT 500`,
    )
    .bind(now.toISOString())
    .all<SummaryRow>();
  return results.map((row) => {
    const prices = Object.values(JSON.parse(row.price_tiers_json) as Record<string, number>);
    return {
      id: row.id,
      name: row.name,
      startsAt: row.starts_at,
      venue: { id: row.venue_id, name: row.venue_name, city: row.venue_city },
      currency: row.currency,
      minPriceCents: Math.min(...prices),
      maxPriceCents: Math.max(...prices),
    };
  });
}

export async function updateEvent(
  db: D1Database,
  id: string,
  patch: UpdateEventInput,
  now = new Date(),
): Promise<TicketedEvent | null> {
  const sets: string[] = [];
  const params: unknown[] = [];
  const columns = {
    name: "name",
    description: "description",
    maxSeatsPerOrder: "max_seats_per_order",
  } as const;
  for (const [key, column] of Object.entries(columns) as [keyof typeof columns, string][]) {
    if (patch[key] !== undefined) {
      sets.push(`${column} = ?`);
      params.push(patch[key]);
    }
  }
  if (patch.startsAt) {
    sets.push("starts_at = ?");
    params.push(iso(patch.startsAt));
  }
  if (patch.endsAt) {
    sets.push("ends_at = ?");
    params.push(iso(patch.endsAt));
  }
  if (patch.priceTiers) {
    sets.push("price_tiers_json = ?");
    params.push(JSON.stringify(patch.priceTiers));
  }
  sets.push("updated_at = ?");
  params.push(now.toISOString());
  const row = await db
    .prepare(`UPDATE events SET ${sets.join(", ")} WHERE id = ? RETURNING *`)
    .bind(...params, id)
    .first<EventRow>();
  return row ? toEvent(row) : null;
}

/** Compare-and-set on status so concurrent publish/cancel requests can't both win. */
export async function transitionEventStatus(
  db: D1Database,
  id: string,
  from: EventStatus[],
  to: EventStatus,
  now = new Date(),
): Promise<TicketedEvent | null> {
  const row = await db
    .prepare(
      `UPDATE events SET status = ?, updated_at = ? WHERE id = ? AND status IN (${from.map(() => "?").join(",")}) RETURNING *`,
    )
    .bind(to, now.toISOString(), id, ...from)
    .first<EventRow>();
  return row ? toEvent(row) : null;
}
