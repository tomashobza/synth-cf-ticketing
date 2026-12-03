import { formatMoney, type Hold, seatLabel } from "@cf-ticketing/shared";
import { ApiClientError, type EventDetail } from "../api.ts";
import { h } from "../dom.ts";
import { href } from "../router.ts";
import { errorBox, formatCountdown, loading, type View } from "./common.ts";

/** Test cards understood by the fake payment provider. */
export const TEST_CARDS = [
  { token: "tok_visa", label: "Visa •••• 4242 (succeeds)" },
  { token: "tok_flaky_2", label: "Visa •••• 0019 (processor hiccups, then succeeds)" },
  { token: "tok_declined", label: "Mastercard •••• 0002 (declined)" },
] as const;

export const checkoutView =
  (eventId: string, holdId: string): View =>
  (root, ctx) => {
    let active = true;
    let stopTimer: (() => void) | null = null;
    root.replaceChildren(loading());

    const render = (detail: EventDetail, hold: Hold) => {
      const countdown = h("span", { class: "countdown", "data-countdown": "" });
      const errorSlot = h("div", { class: "form-error" });
      const tick = () => {
        const remaining = Date.parse(hold.expiresAt) - ctx.now();
        countdown.textContent = formatCountdown(remaining);
        if (remaining <= 0) {
          stopTimer?.();
          root.replaceChildren(
            h("h1", {}, "Your hold expired"),
            h("p", {}, "The seats were released so other fans can buy them."),
            h(
              "a",
              { href: href({ name: "event", eventId }), class: "primary" },
              "Pick seats again",
            ),
          );
        }
      };

      const form = h(
        "form",
        { class: "checkout-form", novalidate: true },
        h(
          "label",
          {},
          "Full name",
          h("input", { name: "customerName", required: true, autocomplete: "name" }),
        ),
        h(
          "label",
          {},
          "Email",
          h("input", { name: "email", type: "email", required: true, autocomplete: "email" }),
        ),
        h(
          "label",
          {},
          "Card",
          h(
            "select",
            { name: "paymentToken" },
            TEST_CARDS.map((c) => h("option", { value: c.token }, c.label)),
          ),
        ),
        errorSlot,
        h(
          "button",
          { type: "submit", class: "primary" },
          `Pay ${formatMoney(hold.amountCents, detail.event.currency)}`,
        ),
        h(
          "button",
          {
            type: "button",
            class: "secondary",
            onclick: async () => {
              await ctx.api.releaseHold(eventId, holdId).catch(() => undefined);
              ctx.navigate(href({ name: "event", eventId }));
            },
          },
          "Cancel",
        ),
      );

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const data = new FormData(form);
        const customerName = String(data.get("customerName") ?? "").trim();
        const email = String(data.get("email") ?? "").trim();
        if (!customerName || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
          errorSlot.textContent = "Please enter your name and a valid email address.";
          return;
        }
        const submit = form.querySelector<HTMLButtonElement>("button[type=submit]");
        if (submit) submit.disabled = true;
        errorSlot.textContent = "";
        try {
          const { order, orderToken } = await ctx.api.createOrder({
            eventId,
            holdId,
            customerName,
            email,
            paymentToken: String(data.get("paymentToken")),
          });
          ctx.orders.save({ orderId: order.id, token: orderToken, eventName: detail.event.name });
          if (active) ctx.navigate(href({ name: "order", orderId: order.id }));
        } catch (error) {
          if (submit) submit.disabled = false;
          errorSlot.textContent =
            error instanceof ApiClientError ? error.message : "Checkout failed.";
        }
      });

      root.replaceChildren(
        h("h1", {}, `Checkout · ${detail.event.name}`),
        h("p", { class: "hold-timer" }, "Seats held for ", countdown),
        h(
          "ul",
          { class: "hold-seats" },
          hold.items.map((item) =>
            h(
              "li",
              {},
              `${seatLabel(item.seatId, detail.venue.layout)} — ${formatMoney(item.priceCents, detail.event.currency)}`,
            ),
          ),
        ),
        form,
      );
      tick();
      stopTimer = ctx.setInterval(tick, 1000);
    };

    Promise.all([ctx.api.getEvent(eventId), ctx.api.getHold(eventId, holdId)])
      .then(([detail, { hold }]) => {
        if (!active) return;
        if (hold.status !== "active") {
          root.replaceChildren(
            h("h1", {}, "This hold is no longer active"),
            h("a", { href: href({ name: "event", eventId }) }, "Pick seats again"),
          );
          return;
        }
        render(detail, hold);
      })
      .catch((error: unknown) => {
        if (active) root.replaceChildren(errorBox(error));
      });

    return () => {
      active = false;
      stopTimer?.();
    };
  };
