import type { Currency } from "@cf-ticketing/shared";

export interface ChargeRequest {
  /** Retries with the same key must never charge twice. */
  idempotencyKey: string;
  amountCents: number;
  currency: Currency;
  paymentToken: string;
  description: string;
}

export interface RefundRequest {
  idempotencyKey: string;
  chargeId: string;
  amountCents: number;
}

export type PaymentFailure = {
  ok: false;
  /** Transient provider/network trouble that is safe to retry with the same idempotency key. */
  retryable: boolean;
  code: string;
  message: string;
};

export type ChargeResult = { ok: true; chargeId: string } | PaymentFailure;
export type RefundResult = { ok: true; refundId: string } | PaymentFailure;

export interface PaymentProvider {
  charge(request: ChargeRequest): Promise<ChargeResult>;
  refund(request: RefundRequest): Promise<RefundResult>;
}
