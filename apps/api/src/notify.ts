import type { NotificationMessage } from "@cf-ticketing/shared";

/** Queue sendBatch accepts at most 100 messages per call. */
const MAX_BATCH = 100;

export async function enqueueNotifications(
  queue: Queue,
  messages: NotificationMessage[],
): Promise<void> {
  for (let i = 0; i < messages.length; i += MAX_BATCH) {
    await queue.sendBatch(
      messages.slice(i, i + MAX_BATCH).map((body) => ({ body, contentType: "json" as const })),
    );
  }
}
