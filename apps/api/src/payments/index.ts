import { FakePaymentProvider } from "./fake.ts";
import type { PaymentProvider } from "./provider.ts";

export type { ChargeResult, PaymentFailure, PaymentProvider, RefundResult } from "./provider.ts";

export function paymentProvider(env: Env): PaymentProvider {
  switch (env.PAYMENT_PROVIDER) {
    case "fake":
      return new FakePaymentProvider(env.FAKE_PAYMENTS);
    default:
      throw new Error(`unsupported PAYMENT_PROVIDER: ${String(env.PAYMENT_PROVIDER)}`);
  }
}
