import { errorFields, log } from "@cf-ticketing/shared";
import { markOrderFailed } from "../db/orders.ts";
import { inventory } from "../inventory/client.ts";

/** Comfortably longer than the checkout hold TTL, so a healthy workflow has always finished by now. */
export const STALE_AFTER_MS = 45 * 60_000;
const BATCH = 100;

const DEAD_STATUSES = new Set(["errored", "terminated", "missing"]);

async function workflowStatus(env: Env, orderId: string): Promise<string> {
  try {
    return (await (await env.CHECKOUT_WORKFLOW.get(orderId)).status()).status;
  } catch {
    // note: get() throws for instances that were never created (e.g. create() failed after the insert)
    return "missing";
  }
}

/**
 * Cron safety net for orders stuck in `pending` because their workflow died
 * outside the compensation path. Releases the seats and fails the order.
 */
export async function reconcileStaleOrders(
  env: Env,
  now = new Date(),
): Promise<{ checked: number; failed: string[] }> {
  const cutoff = new Date(now.getTime() - STALE_AFTER_MS).toISOString();
  const { results } = await env.DB.prepare(
    "SELECT id, event_id FROM orders WHERE status = 'pending' AND created_at < ? ORDER BY created_at LIMIT ?",
  )
    .bind(cutoff, BATCH)
    .all<{ id: string; event_id: string }>();

  const failed: string[] = [];
  for (const order of results) {
    const status = await workflowStatus(env, order.id);
    if (!DEAD_STATUSES.has(status)) continue;
    try {
      const released = await inventory(env, order.event_id).releaseOrder(order.id);
      if (!released.ok && released.reason !== "hold_not_found") continue;
      if (await markOrderFailed(env.DB, order.id, `checkout_abandoned:workflow_${status}`))
        failed.push(order.id);
    } catch (error) {
      log("error", "reconcile failed for order", { orderId: order.id, ...errorFields(error) });
    }
  }
  if (failed.length > 0) log("warn", "reconciled stale orders", { failed });
  return { checked: results.length, failed };
}
