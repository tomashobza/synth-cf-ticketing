import { describe, expect, it } from "vitest";
import { FakePaymentProvider, type FakePaymentStore } from "../../src/payments/fake.ts";

function memoryStore(): FakePaymentStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: async (key) => data.get(key) ?? null,
    put: async (key, value) => {
      data.set(key, value);
    },
  };
}

const request = (paymentToken: string, idempotencyKey = "order:1") => ({
  idempotencyKey,
  amountCents: 5000,
  currency: "EUR" as const,
  paymentToken,
  description: "test",
});

describe("FakePaymentProvider", () => {
  it("charges successful tokens once per idempotency key", async () => {
    const provider = new FakePaymentProvider(memoryStore());
    const first = await provider.charge(request("tok_visa"));
    const second = await provider.charge(request("tok_visa"));
    expect(first.ok && first.chargeId).toMatch(/^ch_/);
    expect(second).toEqual(first);
    const other = await provider.charge(request("tok_visa", "order:2"));
    expect(other.ok && other.chargeId).not.toBe(first.ok && first.chargeId);
  });

  it.each([
    ["tok_declined", "card_declined"],
    ["tok_insufficient_funds", "insufficient_funds"],
    ["tok_expired_card", "expired_card"],
    ["tok_garbage", "invalid_token"],
  ])("declines %s permanently", async (token, code) => {
    const result = await new FakePaymentProvider(memoryStore()).charge(request(token));
    expect(result).toMatchObject({ ok: false, retryable: false, code });
  });

  it("fails flaky tokens the configured number of times", async () => {
    const provider = new FakePaymentProvider(memoryStore());
    const outcomes = [];
    for (let i = 0; i < 4; i++) outcomes.push(await provider.charge(request("tok_flaky_3")));
    expect(outcomes.map((o) => o.ok)).toEqual([false, false, false, true]);
    expect(outcomes[0]).toMatchObject({ retryable: true, code: "provider_timeout" });
  });

  it("keeps an unavailable processor retryable forever", async () => {
    const provider = new FakePaymentProvider(memoryStore());
    for (let i = 0; i < 3; i++) {
      expect(await provider.charge(request("tok_unavailable"))).toMatchObject({
        ok: false,
        retryable: true,
      });
    }
  });

  it("refunds idempotently and never more than was charged", async () => {
    const provider = new FakePaymentProvider(memoryStore());
    const charge = await provider.charge(request("tok_visa"));
    if (!charge.ok) throw new Error("charge failed");
    const refund = await provider.refund({
      idempotencyKey: "r1",
      chargeId: charge.chargeId,
      amountCents: 3000,
    });
    expect(refund.ok && refund.refundId).toMatch(/^re_/);
    expect(
      await provider.refund({ idempotencyKey: "r1", chargeId: charge.chargeId, amountCents: 3000 }),
    ).toEqual(refund);
    expect(
      await provider.refund({ idempotencyKey: "r2", chargeId: charge.chargeId, amountCents: 3000 }),
    ).toMatchObject({ ok: false, code: "refund_exceeds_charge" });
    expect(
      await provider.refund({ idempotencyKey: "r3", chargeId: "ch_missing", amountCents: 1 }),
    ).toMatchObject({
      ok: false,
      code: "charge_not_found",
    });
  });
});
