import { formatMoney, seatLabel } from "@cf-ticketing/shared";
import { ApiClientError, type EventDetail } from "../api.ts";
import { compact, h } from "../dom.ts";
import { href } from "../router.ts";
import {
  createPicker,
  groupRows,
  type PickerState,
  refreshSeats,
  selectionTotal,
  strandedSeats,
  toggleSeat,
} from "../state/seat-picker.ts";
import { errorBox, formatDateTime, loading, type View } from "./common.ts";

const REFRESH_MS = 15_000;

export const eventDetailView =
  (eventId: string): View =>
  (root, ctx) => {
    let active = true;
    let stopRefresh: (() => void) | null = null;
    let detail: EventDetail | null = null;
    let picker: PickerState | null = null;
    let notice: string | null = null;
    let busy = false;

    root.replaceChildren(loading());

    const render = () => {
      if (!detail || !picker) return;
      const { event, venue } = detail;
      const state = picker;
      const selected = new Set(state.selected);
      const stranded = strandedSeats(state);

      const rows = groupRows(state.seats.values(), venue.layout).map((group) =>
        h(
          "div",
          { class: "seat-row", "data-row": `${group.section}-${group.row}` },
          h("span", { class: "row-label" }, `${group.section} ${group.row}`),
          group.seats.map((seat) =>
            h(
              "button",
              {
                type: "button",
                class: `seat seat-${selected.has(seat.seatId) ? "selected" : seat.status}`,
                "data-seat": seat.seatId,
                "aria-pressed": selected.has(seat.seatId) ? "true" : "false",
                "aria-label": `${seatLabel(seat.seatId, venue.layout)}, ${formatMoney(seat.priceCents, event.currency)}, ${seat.status}`,
                disabled: seat.status !== "available" && !selected.has(seat.seatId),
                onclick: () => {
                  const result = toggleSeat(state, seat.seatId);
                  picker = result.state;
                  notice =
                    result.error === "limit"
                      ? `You can select up to ${state.max} seats.`
                      : result.error === "unavailable"
                        ? "That seat is no longer available."
                        : null;
                  render();
                },
              },
              String(seat.number),
            ),
          ),
        ),
      );

      const summary = h(
        "div",
        { class: "selection" },
        h(
          "p",
          {},
          `${state.selected.length} selected · ${formatMoney(selectionTotal(state), event.currency)}`,
        ),
        stranded.length > 0 &&
          h(
            "p",
            { class: "warning" },
            `Your selection leaves a single empty seat (${stranded.join(", ")}).`,
          ),
        notice && h("p", { class: "notice", role: "status" }, notice),
        h(
          "button",
          {
            type: "button",
            class: "primary",
            "data-action": "hold",
            disabled: state.selected.length === 0 || busy || event.status !== "on_sale",
            onclick: () => void holdSelection(),
          },
          busy ? "Reserving…" : "Reserve seats",
        ),
      );

      root.replaceChildren(
        ...compact(
          h("a", { href: href({ name: "events" }), class: "back" }, "← All events"),
          h("h1", {}, event.name),
          h("p", { class: "when" }, formatDateTime(event.startsAt, venue.timezone)),
          h("p", { class: "where" }, `${venue.name}, ${venue.address}, ${venue.city}`),
          event.status === "cancelled" &&
            h("p", { class: "error" }, "This event has been cancelled."),
          event.description && h("p", { class: "description" }, event.description),
          h("div", { class: "stage" }, "STAGE"),
          h("div", { class: "seat-map" }, rows),
          summary,
        ),
      );
    };

    const holdSelection = async () => {
      if (!picker || busy) return;
      busy = true;
      notice = null;
      render();
      try {
        const { hold } = await ctx.api.createHold(eventId, [...picker.selected]);
        if (active) ctx.navigate(href({ name: "checkout", eventId, holdId: hold.holdId }));
      } catch (error) {
        if (!active) return;
        busy = false;
        if (error instanceof ApiClientError && error.code === "seats_unavailable") {
          const taken = (error.details?.seatIds as string[] | undefined) ?? [];
          notice = `Sorry, ${taken.join(", ")} ${taken.length === 1 ? "was" : "were"} just taken.`;
          await refresh();
        } else {
          notice = error instanceof ApiClientError ? error.message : "Could not reserve seats.";
        }
        render();
      }
    };

    const refresh = async () => {
      const availability = await ctx.api.availability(eventId);
      if (!active || !picker) return;
      const result = refreshSeats(picker, availability.seats);
      picker = result.state;
      if (result.lost.length > 0)
        notice = `${result.lost.join(", ")} became unavailable and was removed.`;
      render();
    };

    Promise.all([ctx.api.getEvent(eventId), ctx.api.availability(eventId)])
      .then(([d, availability]) => {
        if (!active) return;
        detail = d;
        picker = createPicker(availability.seats, d.event.maxSeatsPerOrder);
        render();
        stopRefresh = ctx.setInterval(() => {
          refresh().catch(() => undefined);
        }, REFRESH_MS);
      })
      .catch((error: unknown) => {
        if (active)
          root.replaceChildren(
            h("a", { href: href({ name: "events" }) }, "← All events"),
            errorBox(error),
          );
      });

    return () => {
      active = false;
      stopRefresh?.();
    };
  };
