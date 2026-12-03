import { DurableObject } from "cloudflare:workers";
import type { Availability, Hold, HoldStatus, SeatState, SeatStatus } from "@cf-ticketing/shared";
import { newId } from "@cf-ticketing/shared";

export interface InventorySeat {
  seatId: string;
  section: string;
  row: string;
  number: number;
  priceCents: number;
}

export interface ConfigureInput {
  eventId: string;
  seats: InventorySeat[];
  maxSeatsPerHold: number;
  onSale: boolean;
}

export type InventoryFailure =
  | { ok: false; reason: "not_configured" }
  | { ok: false; reason: "not_on_sale" }
  | { ok: false; reason: "too_many_seats"; max: number }
  | { ok: false; reason: "unknown_seats"; seatIds: string[] }
  | { ok: false; reason: "seats_unavailable"; seatIds: string[] }
  | { ok: false; reason: "hold_not_found" }
  | { ok: false; reason: "hold_not_active"; status: HoldStatus }
  | { ok: false; reason: "hold_owned_by_other_order" }
  | { ok: false; reason: "layout_locked"; seatIds: string[] };

export type InventoryResult<T> = ({ ok: true } & T) | InventoryFailure;

type SeatRow = {
  seat_id: string;
  section: string;
  row_label: string;
  number: number;
  price_cents: number;
  status: SeatStatus;
  hold_id: string | null;
};

type HoldRow = {
  hold_id: string;
  status: HoldStatus;
  order_id: string | null;
  amount_cents: number;
  expires_at: number;
};

/**
 * One instance per event. All seat-state transitions happen inside a single
 * synchronous SQLite transaction with no awaits, so two concurrent holds for
 * the same seat can never both succeed.
 */
export class EventInventory extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS seats (
        seat_id TEXT PRIMARY KEY,
        section TEXT NOT NULL,
        row_label TEXT NOT NULL,
        number INTEGER NOT NULL,
        price_cents INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'available',
        hold_id TEXT
      );
      CREATE INDEX IF NOT EXISTS seats_hold_id ON seats (hold_id);
      CREATE TABLE IF NOT EXISTS holds (
        hold_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        order_id TEXT,
        amount_cents INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS holds_status_expires ON holds (status, expires_at);
      CREATE INDEX IF NOT EXISTS holds_order_id ON holds (order_id);
      CREATE TABLE IF NOT EXISTS hold_seats (
        hold_id TEXT NOT NULL,
        seat_id TEXT NOT NULL,
        price_cents INTEGER NOT NULL,
        PRIMARY KEY (hold_id, seat_id)
      );
    `);
  }

  async configure(input: ConfigureInput): Promise<InventoryResult<{ seatCount: number }>> {
    const result = this.ctx.storage.transactionSync((): InventoryResult<{ seatCount: number }> => {
      const existing = this.sql.exec<SeatRow>("SELECT * FROM seats").toArray();
      const incoming = new Map(input.seats.map((s) => [s.seatId, s]));
      const locked = existing.filter((s) => s.status !== "available");
      const lockedMissing = locked.filter((s) => !incoming.has(s.seat_id)).map((s) => s.seat_id);
      if (lockedMissing.length > 0) {
        return { ok: false, reason: "layout_locked", seatIds: lockedMissing };
      }
      const existingIds = new Set(existing.map((s) => s.seat_id));
      for (const s of existing) {
        if (!incoming.has(s.seat_id))
          this.sql.exec("DELETE FROM seats WHERE seat_id = ?", s.seat_id);
      }
      for (const seat of input.seats) {
        if (existingIds.has(seat.seatId)) {
          // note: price changes never touch seats already held or sold; their buyers keep the quoted price
          this.sql.exec(
            "UPDATE seats SET price_cents = ? WHERE seat_id = ? AND status = 'available'",
            seat.priceCents,
            seat.seatId,
          );
        } else {
          this.sql.exec(
            "INSERT INTO seats (seat_id, section, row_label, number, price_cents) VALUES (?, ?, ?, ?, ?)",
            seat.seatId,
            seat.section,
            seat.row,
            seat.number,
            seat.priceCents,
          );
        }
      }
      this.setMeta("event_id", input.eventId);
      this.setMeta("max_seats_per_hold", String(input.maxSeatsPerHold));
      this.setMeta("on_sale", input.onSale ? "1" : "0");
      return { ok: true, seatCount: input.seats.length };
    });
    return result;
  }

  setOnSale(onSale: boolean): InventoryResult<{ onSale: boolean }> {
    if (this.getMeta("event_id") === null) return { ok: false, reason: "not_configured" };
    this.setMeta("on_sale", onSale ? "1" : "0");
    return { ok: true, onSale };
  }

  availability(): InventoryResult<{ availability: Availability }> {
    const eventId = this.getMeta("event_id");
    if (eventId === null) return { ok: false, reason: "not_configured" };
    this.expireDue(Date.now());
    const rows = this.sql
      .exec<SeatRow>("SELECT * FROM seats ORDER BY section, row_label, number")
      .toArray();
    const counts: Record<SeatStatus, number> = { available: 0, held: 0, sold: 0 };
    const seats: SeatState[] = rows.map((r) => {
      counts[r.status]++;
      return {
        seatId: r.seat_id,
        section: r.section,
        row: r.row_label,
        number: r.number,
        priceCents: r.price_cents,
        status: r.status,
      };
    });
    return {
      ok: true,
      availability: { eventId, onSale: this.getMeta("on_sale") === "1", counts, seats },
    };
  }

  async hold(seatIds: string[], ttlMs: number): Promise<InventoryResult<{ hold: Hold }>> {
    const now = Date.now();
    const result = this.ctx.storage.transactionSync((): InventoryResult<{ hold: Hold }> => {
      const eventId = this.getMeta("event_id");
      if (eventId === null) return { ok: false, reason: "not_configured" };
      if (this.getMeta("on_sale") !== "1") return { ok: false, reason: "not_on_sale" };
      const max = Number(this.getMeta("max_seats_per_hold"));
      if (seatIds.length > max) return { ok: false, reason: "too_many_seats", max };
      this.expireDue(now);

      const unique = [...new Set(seatIds)];
      const rows = this.seatsByIds(unique);
      const found = new Set(rows.map((r) => r.seat_id));
      const unknown = unique.filter((id) => !found.has(id));
      if (unknown.length > 0) return { ok: false, reason: "unknown_seats", seatIds: unknown };
      const taken = rows.filter((r) => r.status !== "available").map((r) => r.seat_id);
      if (taken.length > 0) return { ok: false, reason: "seats_unavailable", seatIds: taken };

      const holdId = newId("hold");
      const amount = rows.reduce((sum, r) => sum + r.price_cents, 0);
      const expiresAt = now + ttlMs;
      this.sql.exec(
        "INSERT INTO holds (hold_id, status, order_id, amount_cents, expires_at, created_at) VALUES (?, 'active', NULL, ?, ?, ?)",
        holdId,
        amount,
        expiresAt,
        now,
      );
      for (const row of rows) {
        this.sql.exec(
          "INSERT INTO hold_seats (hold_id, seat_id, price_cents) VALUES (?, ?, ?)",
          holdId,
          row.seat_id,
          row.price_cents,
        );
        this.sql.exec(
          "UPDATE seats SET status = 'held', hold_id = ? WHERE seat_id = ?",
          holdId,
          row.seat_id,
        );
      }
      return this.holdOk(holdId);
    });
    if (result.ok) await this.scheduleAlarm();
    return result;
  }

  getHold(holdId: string): InventoryResult<{ hold: Hold }> {
    this.expireDue(Date.now());
    const hold = this.loadHold(holdId);
    return hold ? { ok: true, hold } : { ok: false, reason: "hold_not_found" };
  }

  async releaseHold(holdId: string): Promise<InventoryResult<{ hold: Hold }>> {
    const result = this.ctx.storage.transactionSync((): InventoryResult<{ hold: Hold }> => {
      const row = this.holdRow(holdId);
      if (!row) return { ok: false, reason: "hold_not_found" };
      if (row.status !== "active")
        return { ok: false, reason: "hold_not_active", status: row.status };
      this.endHold(holdId, "released");
      return this.holdOk(holdId);
    });
    if (result.ok) await this.scheduleAlarm();
    return result;
  }

  /** Moves an active hold into checkout so the short browsing TTL no longer applies. */
  async reserveHold(
    holdId: string,
    orderId: string,
    ttlMs: number,
  ): Promise<InventoryResult<{ hold: Hold }>> {
    const now = Date.now();
    const result = this.ctx.storage.transactionSync((): InventoryResult<{ hold: Hold }> => {
      this.expireDue(now);
      const row = this.holdRow(holdId);
      if (!row) return { ok: false, reason: "hold_not_found" };
      if (row.status === "reserved" || row.status === "confirmed") {
        if (row.order_id !== orderId) return { ok: false, reason: "hold_owned_by_other_order" };
        return this.holdOk(holdId);
      }
      if (row.status !== "active")
        return { ok: false, reason: "hold_not_active", status: row.status };
      this.sql.exec(
        "UPDATE holds SET status = 'reserved', order_id = ?, expires_at = ? WHERE hold_id = ?",
        orderId,
        now + ttlMs,
        holdId,
      );
      return this.holdOk(holdId);
    });
    if (result.ok) await this.scheduleAlarm();
    return result;
  }

  async confirmHold(holdId: string, orderId: string): Promise<InventoryResult<{ hold: Hold }>> {
    const result = this.ctx.storage.transactionSync((): InventoryResult<{ hold: Hold }> => {
      this.expireDue(Date.now());
      const row = this.holdRow(holdId);
      if (!row) return { ok: false, reason: "hold_not_found" };
      if (row.order_id !== null && row.order_id !== orderId) {
        return { ok: false, reason: "hold_owned_by_other_order" };
      }
      if (row.status === "confirmed") return this.holdOk(holdId);
      if (row.status !== "reserved")
        return { ok: false, reason: "hold_not_active", status: row.status };
      this.sql.exec("UPDATE holds SET status = 'confirmed' WHERE hold_id = ?", holdId);
      this.sql.exec("UPDATE seats SET status = 'sold' WHERE hold_id = ?", holdId);
      return this.holdOk(holdId);
    });
    if (result.ok) await this.scheduleAlarm();
    return result;
  }

  /** Compensation and refunds: returns an order's seats to sale whatever stage it reached. */
  async releaseOrder(orderId: string): Promise<InventoryResult<{ releasedSeatIds: string[] }>> {
    const result = this.ctx.storage.transactionSync(
      (): InventoryResult<{ releasedSeatIds: string[] }> => {
        const holds = this.sql
          .exec<HoldRow>("SELECT * FROM holds WHERE order_id = ?", orderId)
          .toArray();
        if (holds.length === 0) return { ok: false, reason: "hold_not_found" };
        const released: string[] = [];
        for (const hold of holds) {
          if (hold.status === "released" || hold.status === "expired") continue;
          released.push(...this.endHold(hold.hold_id, "released"));
        }
        return { ok: true, releasedSeatIds: released };
      },
    );
    if (result.ok) await this.scheduleAlarm();
    return result;
  }

  override async alarm(): Promise<void> {
    this.ctx.storage.transactionSync(() => this.expireDue(Date.now()));
    await this.scheduleAlarm();
  }

  /** Expires every hold whose deadline has passed; returns the expired hold ids. */
  expireDue(now: number): string[] {
    const due = this.sql
      .exec<{ hold_id: string }>(
        "SELECT hold_id FROM holds WHERE status IN ('active', 'reserved') AND expires_at <= ?",
        now,
      )
      .toArray()
      .map((r) => r.hold_id);
    for (const id of due) this.endHold(id, "expired");
    return due;
  }

  private holdOk(holdId: string): { ok: true; hold: Hold } {
    const hold = this.loadHold(holdId);
    if (!hold) throw new Error(`hold ${holdId} vanished inside its own transaction`);
    return { ok: true, hold };
  }

  private endHold(holdId: string, status: "released" | "expired"): string[] {
    const seatIds = this.sql
      .exec<{ seat_id: string }>("SELECT seat_id FROM seats WHERE hold_id = ?", holdId)
      .toArray()
      .map((r) => r.seat_id);
    this.sql.exec(
      "UPDATE seats SET status = 'available', hold_id = NULL WHERE hold_id = ?",
      holdId,
    );
    this.sql.exec("UPDATE holds SET status = ? WHERE hold_id = ?", status, holdId);
    return seatIds;
  }

  private async scheduleAlarm(): Promise<void> {
    const next = this.sql
      .exec<{ next: number | null }>(
        "SELECT MIN(expires_at) AS next FROM holds WHERE status IN ('active', 'reserved')",
      )
      .one().next;
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }

  private seatsByIds(ids: string[]): SeatRow[] {
    if (ids.length === 0) return [];
    return this.sql
      .exec<SeatRow>(
        `SELECT * FROM seats WHERE seat_id IN (${ids.map(() => "?").join(",")})`,
        ...ids,
      )
      .toArray();
  }

  private holdRow(holdId: string): HoldRow | null {
    return (
      this.sql.exec<HoldRow>("SELECT * FROM holds WHERE hold_id = ?", holdId).toArray()[0] ?? null
    );
  }

  private loadHold(holdId: string): Hold | null {
    const row = this.holdRow(holdId);
    if (!row) return null;
    const items = this.sql
      .exec<{ seat_id: string; price_cents: number }>(
        "SELECT seat_id, price_cents FROM hold_seats WHERE hold_id = ? ORDER BY seat_id",
        holdId,
      )
      .toArray()
      .map((r) => ({ seatId: r.seat_id, priceCents: r.price_cents }));
    return {
      holdId: row.hold_id,
      eventId: this.getMeta("event_id") ?? "",
      seatIds: items.map((i) => i.seatId),
      items,
      status: row.status,
      orderId: row.order_id,
      amountCents: row.amount_cents,
      expiresAt: new Date(row.expires_at).toISOString(),
    };
  }

  private getMeta(key: string): string | null {
    return (
      this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0]
        ?.value ?? null
    );
  }

  private setMeta(key: string, value: string): void {
    this.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      value,
    );
  }
}
