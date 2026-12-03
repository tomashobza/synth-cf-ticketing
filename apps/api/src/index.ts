import { app } from "./app.ts";
import { reconcileStaleOrders } from "./checkout/reconcile.ts";

export { CheckoutWorkflow } from "./checkout/workflow.ts";
export { EventInventory } from "./inventory/event-inventory.ts";

export default {
  fetch: app.fetch,
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(reconcileStaleOrders(env, new Date(controller.scheduledTime)));
  },
} satisfies ExportedHandler<Env>;
