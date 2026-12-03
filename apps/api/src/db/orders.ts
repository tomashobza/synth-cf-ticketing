import type { Currency, Order, OrderItem, OrderStatus } from "@cf-ticketing/shared";
import { decodeCursor, type Page, toPage } from "./pagination.ts";

type OrderRow = {
  id: string;
  event_id: string;
  hold_id: string;
  email: string;
  customer_name: string;
  status: OrderStatus;
  amount_cents: number;
  currency: Currency;
  charge_id: string | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
};

function toOrder(row: OrderRow, items: OrderItem[]): Order {
  return {
    id: row.id,
    eventId: row.event_id,
    holdId: row.hold_id,
    email: row.email,
    customerName: row.customer_name,
    status: row.status,
    amountCents: row.amount_cents,
    currency: row.currency,
    chargeId: row.charge_id,
    failureReason: row.failure_reason,
    items,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface NewOrder {
  id: string;
  eventId: string;
  holdId: string;
  email: string;
  customerName: string;
  amountCents: number;
  currency: Currency;
  items: OrderItem[];
}

export type InsertOrderResult =
  | { ok: true; order: Order }
  | { ok: false; reason: "hold_already_used" };

export async function insertOrder(
  db: D1Database,
  order: NewOrder,
  now = new Date(),
): Promise<InsertOrderResult> {
  const ts = now.toISOString();
  const statements = [
    db
      .prepare(
        `INSERT INTO orders (id, event_id, hold_id, email, customer_name, status, amount_cents, currency, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
      )
      .bind(
        order.id,
        order.eventId,
        order.holdId,
        order.email,
        order.customerName,
        order.amountCents,
        order.currency,
        ts,
        ts,
      ),
    ...order.items.map((item) =>
      db
        .prepare("INSERT INTO order_items (order_id, seat_id, price_cents) VALUES (?, ?, ?)")
        .bind(order.id, item.seatId, item.priceCents),
    ),
    historyStatement(db, order.id, "pending", null, ts),
  ];
  try {
    await db.batch(statements);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed: orders\.hold_id/.test(error.message)) {
      return { ok: false, reason: "hold_already_used" };
    }
    throw error;
  }
  return {
    ok: true,
    order: toOrder(
      {
        id: order.id,
        event_id: order.eventId,
        hold_id: order.holdId,
        email: order.email,
        customer_name: order.customerName,
        status: "pending",
        amount_cents: order.amountCents,
        currency: order.currency,
        charge_id: null,
        failure_reason: null,
        created_at: ts,
        updated_at: ts,
      },
      order.items,
    ),
  };
}

function historyStatement(
  db: D1Database,
  orderId: string,
  status: OrderStatus,
  detail: string | null,
  ts: string,
) {
  return db
    .prepare("INSERT INTO order_history (order_id, status, detail, created_at) VALUES (?, ?, ?, ?)")
    .bind(orderId, status, detail, ts);
}

export async function getOrder(db: D1Database, id: string): Promise<Order | null> {
  const row = await db.prepare("SELECT * FROM orders WHERE id = ?").bind(id).first<OrderRow>();
  if (!row) return null;
  const { results } = await db
    .prepare("SELECT seat_id, price_cents FROM order_items WHERE order_id = ? ORDER BY seat_id")
    .bind(id)
    .all<OrderItemRow>();
  return toOrder(
    row,
    results.map((r) => ({ seatId: r.seat_id, priceCents: r.price_cents })),
  );
}

type OrderItemRow = { seat_id: string; price_cents: number };

export async function listOrders(
  db: D1Database,
  opts: {
    limit: number;
    cursor?: string | undefined;
    eventId?: string | undefined;
    status?: OrderStatus | undefined;
    email?: string | undefined;
  },
): Promise<Page<Order>> {
  const cursor = decodeCursor(opts.cursor);
  const where: string[] = [];
  const params: unknown[] = [];
  if (cursor) {
    where.push("(created_at, id) > (?, ?)");
    params.push(cursor.createdAt, cursor.id);
  }
  if (opts.eventId) {
    where.push("event_id = ?");
    params.push(opts.eventId);
  }
  if (opts.status) {
    where.push("status = ?");
    params.push(opts.status);
  }
  if (opts.email) {
    where.push("email = ?");
    params.push(opts.email.toLowerCase());
  }
  const { results } = await db
    .prepare(
      `SELECT * FROM orders ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at, id LIMIT ?`,
    )
    .bind(...params, opts.limit + 1)
    .all<OrderRow>();
  // note: list views omit line items; fetch the order for its seats
  return toPage(results, opts.limit, (row) => toOrder(row, []));
}

/**
 * Status transitions are compare-and-set, so a replayed workflow step or a
 * duplicate admin request can't move an order backwards. Returns whether
 * the row changed.
 */
async function transition(
  db: D1Database,
  id: string,
  from: OrderStatus,
  to: OrderStatus,
  fields: { chargeId?: string | null; failureReason?: string | null },
  now: Date,
): Promise<boolean> {
  const ts = now.toISOString();
  const [update] = await db.batch([
    db
      .prepare(
        `UPDATE orders SET status = ?, charge_id = COALESCE(?, charge_id), failure_reason = COALESCE(?, failure_reason), updated_at = ?
         WHERE id = ? AND status = ?`,
      )
      .bind(to, fields.chargeId ?? null, fields.failureReason ?? null, ts, id, from),
    db
      .prepare(
        `INSERT INTO order_history (order_id, status, detail, created_at)
         SELECT ?, ?, ?, ? WHERE changes() > 0`,
      )
      .bind(id, to, fields.failureReason ?? null, ts),
  ]);
  return (update?.meta.changes ?? 0) > 0;
}

export const markOrderConfirmed = (
  db: D1Database,
  id: string,
  chargeId: string | null,
  now = new Date(),
) => transition(db, id, "pending", "confirmed", { chargeId }, now);

export const markOrderFailed = (db: D1Database, id: string, reason: string, now = new Date()) =>
  transition(db, id, "pending", "failed", { failureReason: reason }, now);

/** Compensation after a confirmation that could not be completed. */
export const markConfirmedOrderFailed = (
  db: D1Database,
  id: string,
  reason: string,
  now = new Date(),
) => transition(db, id, "confirmed", "failed", { failureReason: reason }, now);

export const markOrderRefunded = (db: D1Database, id: string, reason: string, now = new Date()) =>
  transition(db, id, "confirmed", "refunded", { failureReason: reason }, now);

export interface OrderHistoryEntry {
  status: OrderStatus;
  detail: string | null;
  at: string;
}

export async function getOrderHistory(db: D1Database, id: string): Promise<OrderHistoryEntry[]> {
  const { results } = await db
    .prepare("SELECT status, detail, created_at FROM order_history WHERE order_id = ? ORDER BY id")
    .bind(id)
    .all<{ status: OrderStatus; detail: string | null; created_at: string }>();
  return results.map((r) => ({ status: r.status, detail: r.detail, at: r.created_at }));
}

export async function listConfirmedOrdersForEvent(
  db: D1Database,
  eventId: string,
): Promise<Order[]> {
  const { results } = await db
    .prepare(
      "SELECT * FROM orders WHERE event_id = ? AND status = 'confirmed' ORDER BY created_at, id",
    )
    .bind(eventId)
    .all<OrderRow>();
  return results.map((row) => toOrder(row, []));
}
