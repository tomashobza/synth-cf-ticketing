import type { MailProvider, OutgoingEmail, SendResult } from "./provider.ts";

/**
 * Writes mail to the `fake_outbox` table instead of sending it, and simulates
 * provider failures based on the recipient's plus-tag:
 *
 * - `name+bounce@...`: permanent rejection (mailbox does not exist)
 * - `name+tempfail@...`: transient failure forever (ends in the DLQ)
 * - `name+flaky@...`: transient failure on the first two attempts
 */
export class FakeMailProvider implements MailProvider {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  async send(email: OutgoingEmail): Promise<SendResult> {
    const existing = await this.db
      .prepare("SELECT id FROM fake_outbox WHERE idempotency_key = ?")
      .bind(email.idempotencyKey)
      .first<{ id: string }>();
    if (existing) return { ok: true, providerMessageId: existing.id };

    const tag = /\+([a-z]+)@/i.exec(email.to)?.[1]?.toLowerCase();
    if (tag === "bounce") {
      return {
        ok: false,
        retryable: false,
        code: "mailbox_unavailable",
        message: "550 mailbox unavailable",
      };
    }
    if (tag === "tempfail") {
      return {
        ok: false,
        retryable: true,
        code: "service_unavailable",
        message: "421 try again later",
      };
    }
    if (tag === "flaky") {
      const row = await this.db
        .prepare(
          `INSERT INTO fake_send_attempts (idempotency_key, attempts) VALUES (?, 1)
           ON CONFLICT (idempotency_key) DO UPDATE SET attempts = attempts + 1 RETURNING attempts`,
        )
        .bind(email.idempotencyKey)
        .first<{ attempts: number }>();
      if ((row?.attempts ?? 1) <= 2) {
        return { ok: false, retryable: true, code: "rate_limited", message: "451 slow down" };
      }
    }

    const id = `fake_${crypto.randomUUID()}`;
    await this.db
      .prepare(
        `INSERT INTO fake_outbox (id, idempotency_key, to_addr, from_addr, subject, html, text, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        email.idempotencyKey,
        email.to,
        email.from,
        email.subject,
        email.html,
        email.text,
        new Date().toISOString(),
      )
      .run();
    return { ok: true, providerMessageId: id };
  }
}

export interface OutboxEntry {
  id: string;
  to: string;
  from: string;
  subject: string;
  html: string;
  text: string;
  createdAt: string;
}

export async function listOutbox(
  db: D1Database,
  opts: { to?: string | undefined; limit: number },
): Promise<OutboxEntry[]> {
  const where = opts.to ? "WHERE to_addr = ?" : "";
  const params: unknown[] = opts.to ? [opts.to.toLowerCase()] : [];
  const { results } = await db
    .prepare(`SELECT * FROM fake_outbox ${where} ORDER BY created_at DESC, id LIMIT ?`)
    .bind(...params, opts.limit)
    .all<{
      id: string;
      to_addr: string;
      from_addr: string;
      subject: string;
      html: string;
      text: string;
      created_at: string;
    }>();
  return results.map((r) => ({
    id: r.id,
    to: r.to_addr,
    from: r.from_addr,
    subject: r.subject,
    html: r.html,
    text: r.text,
    createdAt: r.created_at,
  }));
}
