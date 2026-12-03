import { ApiError, conflict } from "../http/errors.ts";
import type { InventoryFailure } from "./event-inventory.ts";

export function inventory(env: Env, eventId: string) {
  return env.EVENT_INVENTORY.get(env.EVENT_INVENTORY.idFromName(eventId));
}

/** Maps an inventory failure onto the HTTP error a client should see. */
export function inventoryError(failure: InventoryFailure): ApiError {
  switch (failure.reason) {
    case "not_configured":
    case "not_on_sale":
      return conflict("event_not_on_sale", "event is not on sale");
    case "too_many_seats":
      return new ApiError(422, "too_many_seats", `at most ${failure.max} seats per order`, {
        max: failure.max,
      });
    case "unknown_seats":
      return new ApiError(422, "unknown_seats", "some seats do not exist", {
        seatIds: failure.seatIds,
      });
    case "seats_unavailable":
      return conflict("seats_unavailable", "some seats are no longer available", {
        seatIds: failure.seatIds,
      });
    case "hold_not_found":
      return new ApiError(404, "not_found", "hold not found");
    case "hold_not_active":
      return conflict("hold_not_active", `hold is ${failure.status}`, { status: failure.status });
    case "hold_owned_by_other_order":
      return conflict("hold_already_used", "hold belongs to another order");
    case "layout_locked":
      return conflict("layout_locked", "seats that are held or sold cannot be removed", {
        seatIds: failure.seatIds,
      });
  }
}
