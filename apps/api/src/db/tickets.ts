import type { Ticket, TicketStatus } from "@cf-ticketing/shared";

type TicketRow = {
  id: string;
  order_id: string;
  event_id: string;
  seat_id: string;
  status: TicketStatus;
  qr_payload: string;
  r2_key: string;
  issued_at: string;
  checked_in_at: string | null;
};

export type TicketWithKey = Ticket & { r2Key: string };

function toTicket(row: TicketRow): TicketWithKey {
  return {
    id: row.id,
    orderId: row.order_id,
    eventId: row.event_id,
    seatId: row.seat_id,
    status: row.status,
    qrPayload: row.qr_payload,
    checkedInAt: row.checked_in_at,
    r2Key: row.r2_key,
  };
}

export interface NewTicket {
  id: string;
  orderId: string;
  eventId: string;
  seatId: string;
  qrPayload: string;
  r2Key: string;
}

/** Idempotent: re-issuing the same (order, seat) is a no-op, which keeps workflow retries safe. */
export async function insertTickets(
  db: D1Database,
  tickets: NewTicket[],
  now = new Date(),
): Promise<void> {
  if (tickets.length === 0) return;
  const ts = now.toISOString();
  await db.batch(
    tickets.map((t) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO tickets (id, order_id, event_id, seat_id, status, qr_payload, r2_key, issued_at)
           VALUES (?, ?, ?, ?, 'valid', ?, ?, ?)`,
        )
        .bind(t.id, t.orderId, t.eventId, t.seatId, t.qrPayload, t.r2Key, ts),
    ),
  );
}

export async function listTicketsForOrder(
  db: D1Database,
  orderId: string,
): Promise<TicketWithKey[]> {
  const { results } = await db
    .prepare("SELECT * FROM tickets WHERE order_id = ? ORDER BY seat_id")
    .bind(orderId)
    .all<TicketRow>();
  return results.map(toTicket);
}

export async function getTicket(db: D1Database, id: string): Promise<TicketWithKey | null> {
  const row = await db.prepare("SELECT * FROM tickets WHERE id = ?").bind(id).first<TicketRow>();
  return row ? toTicket(row) : null;
}

/** Single conditional UPDATE so two scanners at different gates can't both admit one ticket. */
export async function checkInTicket(
  db: D1Database,
  id: string,
  now = new Date(),
): Promise<boolean> {
  const result = await db
    .prepare(
      "UPDATE tickets SET status = 'checked_in', checked_in_at = ? WHERE id = ? AND status = 'valid'",
    )
    .bind(now.toISOString(), id)
    .run();
  return result.meta.changes > 0;
}

export async function voidTicketsForOrder(db: D1Database, orderId: string): Promise<number> {
  const result = await db
    .prepare("UPDATE tickets SET status = 'void' WHERE order_id = ? AND status != 'void'")
    .bind(orderId)
    .run();
  return result.meta.changes;
}
