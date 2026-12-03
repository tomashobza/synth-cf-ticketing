import { ApiClient } from "./api.ts";
import { h } from "./dom.ts";
import { parseRoute } from "./router.ts";
import { OrderTokenStore } from "./state/order-tokens.ts";
import { checkoutView } from "./views/checkout.ts";
import type { AppContext, View } from "./views/common.ts";
import { eventDetailView } from "./views/event-detail.ts";
import { eventsListView } from "./views/events-list.ts";
import { orderView } from "./views/order.ts";

export function viewFor(hash: string): View {
  const route = parseRoute(hash);
  switch (route.name) {
    case "events":
      return eventsListView;
    case "event":
      return eventDetailView(route.eventId);
    case "checkout":
      return checkoutView(route.eventId, route.holdId);
    case "order":
      return orderView(route.orderId);
    case "not_found":
      return (root) => {
        root.replaceChildren(
          h("h1", {}, "Page not found"),
          h("a", { href: "#/" }, "Back to events"),
        );
        return () => undefined;
      };
  }
}

export function defaultContext(win: Window): AppContext {
  return {
    api: new ApiClient(import.meta.env.VITE_API_BASE ?? "/api"),
    orders: new OrderTokenStore(win.localStorage),
    navigate: (hash) => {
      win.location.hash = hash;
    },
    now: () => Date.now(),
    setInterval: (fn, ms) => {
      const id = win.setInterval(fn, ms);
      return () => win.clearInterval(id);
    },
  };
}

/** Mounts the router; returns a function that unmounts everything. */
export function mount(
  root: HTMLElement,
  win: Window,
  ctx: AppContext = defaultContext(win),
): () => void {
  let cleanup: () => void = () => undefined;
  const show = () => {
    cleanup();
    cleanup = viewFor(win.location.hash)(root, ctx);
    win.scrollTo?.(0, 0);
  };
  win.addEventListener("hashchange", show);
  show();
  return () => {
    win.removeEventListener("hashchange", show);
    cleanup();
  };
}
