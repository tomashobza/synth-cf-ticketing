import { type Currency, formatMoney } from "@cf-ticketing/shared";

export function formatEventDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(date);
}

export const price = (cents: number, currency: Currency) => formatMoney(cents, currency);

export function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || "there";
}
