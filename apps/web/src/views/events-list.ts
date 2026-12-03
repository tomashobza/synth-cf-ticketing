import { formatMoney } from "@cf-ticketing/shared";
import { h } from "../dom.ts";
import { href } from "../router.ts";
import { errorBox, formatDateTime, loading, type View } from "./common.ts";

export const eventsListView: View = (root, ctx) => {
  let active = true;
  root.replaceChildren(h("h1", {}, "Upcoming events"), loading());
  ctx.api
    .listEvents()
    .then(({ events }) => {
      if (!active) return;
      if (events.length === 0) {
        root.replaceChildren(
          h("h1", {}, "Upcoming events"),
          h("p", { class: "empty" }, "No events on sale right now."),
        );
        return;
      }
      const cards = events.map((e) =>
        h(
          "li",
          { class: "event-card" },
          h("a", { href: href({ name: "event", eventId: e.id }) }, h("h2", {}, e.name)),
          h("p", { class: "when" }, formatDateTime(e.startsAt)),
          h("p", { class: "where" }, `${e.venue.name}, ${e.venue.city}`),
          h(
            "p",
            { class: "price" },
            e.minPriceCents === e.maxPriceCents
              ? formatMoney(e.minPriceCents, e.currency)
              : `${formatMoney(e.minPriceCents, e.currency)} – ${formatMoney(e.maxPriceCents, e.currency)}`,
          ),
        ),
      );
      root.replaceChildren(h("h1", {}, "Upcoming events"), h("ul", { class: "event-list" }, cards));
    })
    .catch((error: unknown) => {
      if (active) root.replaceChildren(h("h1", {}, "Upcoming events"), errorBox(error));
    });
  return () => {
    active = false;
  };
};
