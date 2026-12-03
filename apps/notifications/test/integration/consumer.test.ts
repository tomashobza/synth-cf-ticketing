import {
  createExecutionContext,
  createMessageBatch,
  env,
  getQueueResult,
  SELF,
} from "cloudflare:test";
import { issueToken } from "@cf-ticketing/shared";
import { describe, expect, it, vi } from "vitest";
import { DEAD_LETTER_QUEUE, MAIN_QUEUE } from "../../src/consumer.ts";
import { getDelivery, listDeadLetters } from "../../src/deliveries.ts";
import worker from "../../src/index.ts";
import { listOutbox } from "../../src/mail/fake.ts";
import { confirmed, failed } from "../fixtures.ts";

let seq = 0;

async function deliver(queue: string, bodies: unknown[], attempts = 1) {
  const batch = createMessageBatch(
    queue,
    bodies.map((body) => ({ id: `m${++seq}`, timestamp: new Date(), attempts, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env, ctx);
  return getQueueResult(batch, ctx);
}

async function adminFetch(path: string, init: RequestInit = {}) {
  const token = await issueToken(env.API_TOKEN_SECRET, {
    sub: "ops",
    role: "admin",
    ttlSeconds: 600,
  });
  return SELF.fetch(`https://notifications.test${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...init.headers },
  });
}

describe("queue consumer", () => {
  it("renders, sends and acks a confirmation", async () => {
    const message = confirmed({ email: "sent@example.com" });
    const result = await deliver(MAIN_QUEUE, [message]);
    expect(result.explicitAcks).toEqual([`m${seq}`]);
    expect(result.retryMessages).toEqual([]);

    const [mail] = await listOutbox(env.DB, { to: "sent@example.com", limit: 5 });
    expect(mail?.subject).toBe("Your 2 tickets for Night <Shift>");
    expect(mail?.from).toBe("Tickets <tickets@cf-ticketing.local>");
    const delivery = await getDelivery(env.DB, message.messageId);
    expect(delivery).toMatchObject({ status: "sent", attempts: 1, recipient: "sent@example.com" });
    expect(delivery?.providerMessageId).toBe(mail?.id);
  });

  it("does not send a redelivered message twice", async () => {
    const message = confirmed({ email: "dupe@example.com" });
    await deliver(MAIN_QUEUE, [message]);
    const second = await deliver(MAIN_QUEUE, [message], 2);
    expect(second.explicitAcks).toHaveLength(1);
    expect(await listOutbox(env.DB, { to: "dupe@example.com", limit: 5 })).toHaveLength(1);
  });

  it("dead-letters malformed messages without retrying", async () => {
    const result = await deliver(MAIN_QUEUE, [{ type: "order.confirmed", email: "nope" }]);
    expect(result.explicitAcks).toHaveLength(1);
    const [letter] = await listDeadLetters(env.DB, { includeReplayed: false, limit: 1 });
    expect(letter).toMatchObject({ queue: MAIN_QUEUE, messageId: null });
    expect(letter?.error).toMatch(/^invalid_message/);
  });

  it("records permanent bounces and acks them", async () => {
    const message = failed();
    message.email = "gone+bounce@example.com";
    const result = await deliver(MAIN_QUEUE, [message]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(await getDelivery(env.DB, message.messageId)).toMatchObject({
      status: "failed",
      error: "mailbox_unavailable: 550 mailbox unavailable",
    });
    // a bounced message that is redelivered stays failed and is not retried
    expect((await deliver(MAIN_QUEUE, [message], 2)).explicitAcks).toHaveLength(1);
  });

  it("retries transient failures with backoff", async () => {
    const message = failed();
    message.email = "later+tempfail@example.com";
    const result = await deliver(MAIN_QUEUE, [message], 3);
    expect(result.explicitAcks).toEqual([]);
    // note: the test harness does not surface delaySeconds; the schedule itself is unit-tested
    expect(result.retryMessages.map((r) => r.msgId)).toEqual([`m${seq}`]);
    expect(await getDelivery(env.DB, message.messageId)).toMatchObject({ status: "retrying" });
  });

  it("eventually delivers to a flaky provider", async () => {
    const message = confirmed({ email: "wobbly+flaky@example.com" });
    expect((await deliver(MAIN_QUEUE, [message], 1)).retryMessages).toHaveLength(1);
    expect((await deliver(MAIN_QUEUE, [message], 2)).retryMessages).toHaveLength(1);
    expect((await deliver(MAIN_QUEUE, [message], 3)).explicitAcks).toHaveLength(1);
    expect(await getDelivery(env.DB, message.messageId)).toMatchObject({
      status: "sent",
      attempts: 3,
    });
  });

  it("handles each message in a batch independently", async () => {
    const good = confirmed({ email: "batch@example.com" });
    const bad = failed();
    bad.email = "batch+tempfail@example.com";
    const result = await deliver(MAIN_QUEUE, [good, bad]);
    expect(result.explicitAcks).toHaveLength(1);
    expect(result.retryMessages).toHaveLength(1);
  });

  it("stores dead letters with the last delivery error", async () => {
    const message = failed();
    message.email = "dead+tempfail@example.com";
    await deliver(MAIN_QUEUE, [message], 5);
    const result = await deliver(DEAD_LETTER_QUEUE, [message], 1);
    expect(result.explicitAcks).toHaveLength(1);
    const letters = await listDeadLetters(env.DB, { includeReplayed: false, limit: 50 });
    const letter = letters.find((l) => l.messageId === message.messageId);
    expect(letter).toMatchObject({
      queue: DEAD_LETTER_QUEUE,
      error: "service_unavailable: 421 try again later",
      attempts: 1,
    });
  });
});

describe("real queue", () => {
  it("consumes messages sent to the queue binding", async () => {
    const message = confirmed({ email: "live@example.com" });
    await env.NOTIFICATIONS.send(message, { contentType: "json" });
    await vi.waitFor(
      async () =>
        expect(await listOutbox(env.DB, { to: "live@example.com", limit: 1 })).toHaveLength(1),
      { timeout: 10_000, interval: 100 },
    );
  });
});

describe("admin API", () => {
  it("requires an admin token", async () => {
    expect((await SELF.fetch("https://notifications.test/v1/outbox")).status).toBe(401);
    const scanner = await issueToken(env.API_TOKEN_SECRET, {
      sub: "s",
      role: "scanner",
      ttlSeconds: 60,
    });
    const res = await SELF.fetch("https://notifications.test/v1/outbox", {
      headers: { authorization: `Bearer ${scanner}` },
    });
    expect(res.status).toBe(403);
    expect((await SELF.fetch("https://notifications.test/health")).status).toBe(200);
  });

  it("lists the outbox and deliveries", async () => {
    const message = confirmed({ email: "outbox@example.com" });
    await deliver(MAIN_QUEUE, [message]);
    const res = await adminFetch("/v1/outbox?to=outbox@example.com");
    const { messages } = (await res.json()) as { messages: { subject: string }[] };
    expect(messages).toHaveLength(1);
    const delivery = await adminFetch(`/v1/deliveries/${encodeURIComponent(message.messageId)}`);
    expect(delivery.status).toBe(200);
    expect((await adminFetch("/v1/deliveries/unknown")).status).toBe(404);
    expect((await adminFetch("/v1/outbox?limit=0")).status).toBe(422);
  });

  it("replays a dead letter exactly once", async () => {
    const message = confirmed({ email: "replay@example.com" });
    await deliver(DEAD_LETTER_QUEUE, [message]);
    const list = (await (await adminFetch("/v1/dead-letters")).json()) as {
      deadLetters: { id: number; messageId: string }[];
    };
    const letter = list.deadLetters.find((l) => l.messageId === message.messageId);
    if (!letter) throw new Error("dead letter missing");

    const replay = await adminFetch(`/v1/dead-letters/${letter.id}/replay`, { method: "POST" });
    expect(replay.status).toBe(202);
    expect(
      (await adminFetch(`/v1/dead-letters/${letter.id}/replay`, { method: "POST" })).status,
    ).toBe(409);
    expect((await adminFetch("/v1/dead-letters/999999/replay", { method: "POST" })).status).toBe(
      404,
    );

    await vi.waitFor(
      async () =>
        expect(await listOutbox(env.DB, { to: "replay@example.com", limit: 1 })).toHaveLength(1),
      { timeout: 10_000, interval: 100 },
    );
    const remaining = (await (await adminFetch("/v1/dead-letters")).json()) as {
      deadLetters: { id: number }[];
    };
    expect(remaining.deadLetters.map((l) => l.id)).not.toContain(letter.id);
  });
});
