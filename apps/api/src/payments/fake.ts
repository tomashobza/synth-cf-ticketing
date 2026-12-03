import { newId } from "@cf-ticketing/shared";
import type {
  ChargeRequest,
  ChargeResult,
  PaymentProvider,
  RefundRequest,
  RefundResult,
} from "./provider.ts";

/** The subset of KVNamespace the fake needs, so unit tests can pass a Map-backed store. */
export interface FakePaymentStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

interface StoredCharge {
  chargeId: string;
  amountCents: number;
  refundedCents: number;
}

/**
 * Deterministic stand-in for a card processor. Behaviour is selected by the
 * payment token so tests and local dev can exercise every failure path:
 *
 * - `tok_visa`, `tok_mastercard`, `tok_ok_*`: succeed
 * - `tok_declined`, `tok_insufficient_funds`, `tok_expired_card`: permanent decline
 * - `tok_flaky_<n>`: transient failure for the first n attempts per idempotency key
 * - `tok_unavailable`: transient failure forever
 * - anything else: invalid token (permanent)
 */
export class FakePaymentProvider implements PaymentProvider {
  private readonly store: FakePaymentStore;

  constructor(store: FakePaymentStore) {
    this.store = store;
  }

  async charge(request: ChargeRequest): Promise<ChargeResult> {
    const existing = await this.loadCharge(request.idempotencyKey);
    if (existing) return { ok: true, chargeId: existing.chargeId };

    const token = request.paymentToken;
    if (token === "tok_visa" || token === "tok_mastercard" || token.startsWith("tok_ok")) {
      return this.recordCharge(request);
    }
    const decline = DECLINES[token];
    if (decline)
      return {
        ok: false,
        retryable: false,
        code: decline,
        message: `card ${decline.replaceAll("_", " ")}`,
      };
    if (token === "tok_unavailable") {
      return {
        ok: false,
        retryable: true,
        code: "provider_unavailable",
        message: "processor unavailable",
      };
    }
    const flaky = /^tok_flaky_(\d{1,2})$/.exec(token);
    if (flaky) {
      const attempts = await this.bumpAttempts(request.idempotencyKey);
      if (attempts <= Number(flaky[1])) {
        return {
          ok: false,
          retryable: true,
          code: "provider_timeout",
          message: `attempt ${attempts} timed out`,
        };
      }
      return this.recordCharge(request);
    }
    return { ok: false, retryable: false, code: "invalid_token", message: "unknown payment token" };
  }

  async refund(request: RefundRequest): Promise<RefundResult> {
    const done = await this.store.get(`refund:${request.idempotencyKey}`);
    if (done) return { ok: true, refundId: done };
    const chargeKey = await this.store.get(`charge-id:${request.chargeId}`);
    const charge = chargeKey ? await this.loadCharge(chargeKey) : null;
    if (!charge || !chargeKey) {
      return { ok: false, retryable: false, code: "charge_not_found", message: "no such charge" };
    }
    if (charge.refundedCents + request.amountCents > charge.amountCents) {
      return {
        ok: false,
        retryable: false,
        code: "refund_exceeds_charge",
        message: "refund exceeds captured amount",
      };
    }
    const refundId = newId("refund");
    charge.refundedCents += request.amountCents;
    await this.store.put(`charge:${chargeKey}`, JSON.stringify(charge));
    await this.store.put(`refund:${request.idempotencyKey}`, refundId);
    return { ok: true, refundId };
  }

  private async recordCharge(request: ChargeRequest): Promise<ChargeResult> {
    const charge: StoredCharge = {
      chargeId: newId("charge"),
      amountCents: request.amountCents,
      refundedCents: 0,
    };
    await this.store.put(`charge:${request.idempotencyKey}`, JSON.stringify(charge));
    await this.store.put(`charge-id:${charge.chargeId}`, request.idempotencyKey);
    return { ok: true, chargeId: charge.chargeId };
  }

  private async loadCharge(idempotencyKey: string): Promise<StoredCharge | null> {
    const raw = await this.store.get(`charge:${idempotencyKey}`);
    return raw ? (JSON.parse(raw) as StoredCharge) : null;
  }

  private async bumpAttempts(idempotencyKey: string): Promise<number> {
    const key = `attempts:${idempotencyKey}`;
    const attempts = Number((await this.store.get(key)) ?? "0") + 1;
    await this.store.put(key, String(attempts));
    return attempts;
  }
}

const DECLINES: Record<string, string> = {
  tok_declined: "card_declined",
  tok_insufficient_funds: "insufficient_funds",
  tok_expired_card: "expired_card",
};
