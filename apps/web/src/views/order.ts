import { formatMoney, type Order, type Ticket } from "@cf-ticketing/shared";
import { compact, h } from "../dom.ts";
import { href } from "../router.ts";
import { errorBox, loading, type View } from "./common.ts";

const POLL_MS = 1500;

const FAILURE_COPY: Record<string, string> = {
  payment_declined: "Your card was declined.",
  payment_unavailable: "The payment provider was unavailable.",
  reserve_failed: "Your seat hold expired before checkout completed.",
};

export function failureMessage(reason: string | null): string {
  const key = reason?.split(":")[0] ?? "";
  return FAILURE_COPY[key] ?? "Checkout could not be completed.";
}

export const orderView =
  (orderId: string): View =>
  (root, ctx) => {
    let active = true;
    let stopPolling: (() => void) | null = null;
    const saved = ctx.orders.get(orderId);
    if (!saved) {
      root.replaceChildren(
        h("h1", {}, "Order not found on this device"),
        h("p", {}, "Use the link in your confirmation email to view this order."),
      );
      return () => undefined;
    }

    const renderOrder = (order: Order, tickets: Ticket[]) => {
      const status =
        order.status === "pending"
          ? h("p", { class: "status pending", role: "status" }, "Processing your payment…")
          : order.status === "confirmed"
            ? h(
                "p",
                { class: "status confirmed" },
                "Confirmed! Your tickets are below and on their way by email.",
              )
            : order.status === "refunded"
              ? h("p", { class: "status refunded" }, "This order was refunded.")
              : h(
                  "p",
                  { class: "status failed", role: "alert" },
                  failureMessage(order.failureReason),
                );
      root.replaceChildren(
        ...compact(
          h("h1", {}, saved.eventName),
          h("p", { class: "order-id" }, `Order ${order.id}`),
          status,
          h(
            "p",
            {},
            `${order.items.length} seats · ${formatMoney(order.amountCents, order.currency)}`,
          ),
          tickets.length > 0 &&
            h(
              "ul",
              { class: "tickets" },
              tickets.map((t) =>
                h(
                  "li",
                  { class: `ticket ticket-${t.status}` },
                  h("strong", {}, t.seatId),
                  h("code", {}, t.qrPayload),
                ),
              ),
            ),
          h("a", { href: href({ name: "events" }) }, "Browse more events"),
        ),
      );
    };

    const poll = async () => {
      const { order } = await ctx.api.getOrder(orderId, saved.token);
      if (!active) return;
      if (order.status === "pending") {
        renderOrder(order, []);
        return;
      }
      stopPolling?.();
      stopPolling = null;
      const { tickets } =
        order.status === "confirmed"
          ? await ctx.api.getTickets(orderId, saved.token)
          : { tickets: [] };
      if (active) renderOrder(order, tickets);
    };

    root.replaceChildren(loading("Loading your order…"));
    poll()
      .then(() => {
        if (active && root.querySelector(".status.pending")) {
          stopPolling = ctx.setInterval(() => {
            poll().catch((error: unknown) => {
              stopPolling?.();
              if (active) root.replaceChildren(errorBox(error));
            });
          }, POLL_MS);
        }
      })
      .catch((error: unknown) => {
        if (active) root.replaceChildren(errorBox(error));
      });

    return () => {
      active = false;
      stopPolling?.();
    };
  };
