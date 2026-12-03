import {
  formatIssues,
  log,
  type NotificationMessage,
  NotificationMessageSchema,
} from "@cf-ticketing/shared";
import * as v from "valibot";
import { getDelivery, insertDeadLetter, recordDelivery } from "./deliveries.ts";
import type { MailProvider } from "./mail/provider.ts";
import { render } from "./templates/index.ts";

export const MAIN_QUEUE = "ticketing-notifications";
export const DEAD_LETTER_QUEUE = "ticketing-notifications-dlq";

const MAX_RETRY_DELAY_SECONDS = 15 * 60;

/** Exponential backoff: 10s, 20s, 40s ... capped at 15 minutes. */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(MAX_RETRY_DELAY_SECONDS, 10 * 2 ** Math.max(0, attempts - 1));
}

export interface ConsumerDeps {
  db: D1Database;
  mailer: MailProvider;
  from: string;
  publicBaseUrl: string;
}

export type Outcome = "sent" | "duplicate" | "retry" | "failed" | "invalid";

export async function handleMessage(
  message: Message<unknown>,
  deps: ConsumerDeps,
): Promise<Outcome> {
  const parsed = v.safeParse(NotificationMessageSchema, message.body);
  if (!parsed.success) {
    // note: retrying can't fix a malformed body, so park it for a human straight away
    await insertDeadLetter(deps.db, {
      messageId: null,
      queue: MAIN_QUEUE,
      body: message.body,
      attempts: message.attempts,
      error: `invalid_message: ${JSON.stringify(formatIssues(parsed.issues))}`,
    });
    message.ack();
    return "invalid";
  }
  const body: NotificationMessage = parsed.output;

  const existing = await getDelivery(deps.db, body.messageId);
  if (existing?.status === "sent" || existing?.status === "failed") {
    message.ack();
    return "duplicate";
  }

  const email = render(body, { publicBaseUrl: deps.publicBaseUrl });
  const base = {
    messageId: body.messageId,
    type: body.type,
    recipient: body.email,
    subject: email.subject,
  };
  const result = await deps.mailer.send({
    ...email,
    to: body.email,
    from: deps.from,
    idempotencyKey: body.messageId,
  });

  if (result.ok) {
    await recordDelivery(deps.db, {
      ...base,
      status: "sent",
      providerMessageId: result.providerMessageId,
    });
    message.ack();
    return "sent";
  }
  const error = `${result.code}: ${result.message}`;
  if (result.retryable) {
    await recordDelivery(deps.db, { ...base, status: "retrying", error });
    message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
    return "retry";
  }
  await recordDelivery(deps.db, { ...base, status: "failed", error });
  log("warn", "permanent mail failure", { messageId: body.messageId, code: result.code });
  message.ack();
  return "failed";
}

export async function handleBatch(
  batch: MessageBatch<unknown>,
  deps: ConsumerDeps,
): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (const message of batch.messages) {
    try {
      outcomes.push(await handleMessage(message, deps));
    } catch (error) {
      // one bad message (e.g. a D1 blip) must not force the whole batch to redeliver
      log("error", "notification handler crashed", {
        id: message.id,
        error: error instanceof Error ? error.message : String(error),
      });
      message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
      outcomes.push("retry");
    }
  }
  return outcomes;
}

/** Messages land here once the main queue exhausts its retries. */
export async function handleDeadLetters(
  batch: MessageBatch<unknown>,
  db: D1Database,
): Promise<void> {
  for (const message of batch.messages) {
    const body = message.body as { messageId?: unknown } | null;
    const messageId = typeof body?.messageId === "string" ? body.messageId : null;
    const delivery = messageId ? await getDelivery(db, messageId) : null;
    await insertDeadLetter(db, {
      messageId,
      queue: DEAD_LETTER_QUEUE,
      body: message.body,
      attempts: delivery?.attempts ?? message.attempts,
      error: delivery?.error ?? "retries_exhausted",
    });
    log("error", "notification dead-lettered", { messageId, error: delivery?.error });
    message.ack();
  }
}
