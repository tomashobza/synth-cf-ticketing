export type DeliveryStatus = "sent" | "retrying" | "failed";

export interface Delivery {
  messageId: string;
  type: string;
  recipient: string;
  subject: string;
  status: DeliveryStatus;
  providerMessageId: string | null;
  error: string | null;
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

type DeliveryRow = {
  message_id: string;
  type: string;
  recipient: string;
  subject: string;
  status: DeliveryStatus;
  provider_message_id: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
  updated_at: string;
};

const toDelivery = (r: DeliveryRow): Delivery => ({
  messageId: r.message_id,
  type: r.type,
  recipient: r.recipient,
  subject: r.subject,
  status: r.status,
  providerMessageId: r.provider_message_id,
  error: r.error,
  attempts: r.attempts,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export async function getDelivery(db: D1Database, messageId: string): Promise<Delivery | null> {
  const row = await db
    .prepare("SELECT * FROM deliveries WHERE message_id = ?")
    .bind(messageId)
    .first<DeliveryRow>();
  return row ? toDelivery(row) : null;
}

export async function recordDelivery(
  db: D1Database,
  d: {
    messageId: string;
    type: string;
    recipient: string;
    subject: string;
    status: DeliveryStatus;
    providerMessageId?: string | null;
    error?: string | null;
  },
  now = new Date(),
): Promise<void> {
  const ts = now.toISOString();
  await db
    .prepare(
      `INSERT INTO deliveries (message_id, type, recipient, subject, status, provider_message_id, error, attempts, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (message_id) DO UPDATE SET
         status = excluded.status,
         provider_message_id = COALESCE(excluded.provider_message_id, deliveries.provider_message_id),
         error = excluded.error,
         attempts = deliveries.attempts + 1,
         updated_at = excluded.updated_at`,
    )
    .bind(
      d.messageId,
      d.type,
      d.recipient,
      d.subject,
      d.status,
      d.providerMessageId ?? null,
      d.error ?? null,
      ts,
      ts,
    )
    .run();
}

export interface DeadLetter {
  id: number;
  messageId: string | null;
  queue: string;
  body: unknown;
  attempts: number;
  error: string | null;
  receivedAt: string;
  replayedAt: string | null;
}

type DeadLetterRow = {
  id: number;
  message_id: string | null;
  queue: string;
  body_json: string;
  attempts: number;
  error: string | null;
  received_at: string;
  replayed_at: string | null;
};

const toDeadLetter = (r: DeadLetterRow): DeadLetter => ({
  id: r.id,
  messageId: r.message_id,
  queue: r.queue,
  body: JSON.parse(r.body_json),
  attempts: r.attempts,
  error: r.error,
  receivedAt: r.received_at,
  replayedAt: r.replayed_at,
});

export async function insertDeadLetter(
  db: D1Database,
  d: {
    messageId: string | null;
    queue: string;
    body: unknown;
    attempts: number;
    error: string | null;
  },
  now = new Date(),
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO dead_letters (message_id, queue, body_json, attempts, error, received_at) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      d.messageId,
      d.queue,
      JSON.stringify(d.body ?? null),
      d.attempts,
      d.error,
      now.toISOString(),
    )
    .run();
}

export async function listDeadLetters(
  db: D1Database,
  opts: { includeReplayed: boolean; limit: number },
): Promise<DeadLetter[]> {
  const where = opts.includeReplayed ? "" : "WHERE replayed_at IS NULL";
  const { results } = await db
    .prepare(`SELECT * FROM dead_letters ${where} ORDER BY id DESC LIMIT ?`)
    .bind(opts.limit)
    .all<DeadLetterRow>();
  return results.map(toDeadLetter);
}

export async function getDeadLetter(db: D1Database, id: number): Promise<DeadLetter | null> {
  const row = await db
    .prepare("SELECT * FROM dead_letters WHERE id = ?")
    .bind(id)
    .first<DeadLetterRow>();
  return row ? toDeadLetter(row) : null;
}

/** Returns false when someone else already replayed it. */
export async function markReplayed(db: D1Database, id: number, now = new Date()): Promise<boolean> {
  const result = await db
    .prepare("UPDATE dead_letters SET replayed_at = ? WHERE id = ? AND replayed_at IS NULL")
    .bind(now.toISOString(), id)
    .run();
  return result.meta.changes > 0;
}
