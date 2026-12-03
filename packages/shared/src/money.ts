export const CURRENCIES = ["USD", "EUR", "GBP", "CZK"] as const;
export type Currency = (typeof CURRENCIES)[number];

export function formatMoney(cents: number, currency: Currency, locale = "en-US"): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency }).format(cents / 100);
}

/** Sums integer cent amounts, refusing anything that would lose precision. */
export function sumCents(amounts: readonly number[]): number {
  let total = 0;
  for (const amount of amounts) {
    if (!Number.isSafeInteger(amount) || amount < 0) {
      throw new RangeError(`invalid cent amount: ${amount}`);
    }
    total += amount;
  }
  if (!Number.isSafeInteger(total)) throw new RangeError("total overflows safe integer range");
  return total;
}
