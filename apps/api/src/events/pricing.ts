import { expandLayout, type VenueLayout } from "@cf-ticketing/shared";
import { ApiError } from "../http/errors.ts";
import type { InventorySeat } from "../inventory/event-inventory.ts";

/** Every section needs a price and no tier may name a section the venue doesn't have. */
export function checkPriceTiers(layout: VenueLayout, tiers: Record<string, number>): void {
  const sections = new Set(layout.sections.map((s) => s.id));
  const missing = [...sections].filter((id) => tiers[id] === undefined);
  const unknown = Object.keys(tiers).filter((id) => !sections.has(id));
  if (missing.length || unknown.length) {
    throw new ApiError(422, "invalid_price_tiers", "price tiers must match the venue sections", {
      missing,
      unknown,
    });
  }
}

export function inventorySeats(
  layout: VenueLayout,
  tiers: Record<string, number>,
): InventorySeat[] {
  return expandLayout(layout).map((seat) => ({ ...seat, priceCents: tiers[seat.section] ?? 0 }));
}
