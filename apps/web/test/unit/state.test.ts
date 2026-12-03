import type { SeatState } from "@cf-ticketing/shared";
import { describe, expect, it } from "vitest";
import { href, parseRoute } from "../../src/router.ts";
import { OrderTokenStore } from "../../src/state/order-tokens.ts";
import {
  createPicker,
  groupRows,
  refreshSeats,
  selectionTotal,
  strandedSeats,
  toggleSeat,
} from "../../src/state/seat-picker.ts";

const EVT = `evt_${"a".repeat(32)}`;
const HLD = `hld_${"b".repeat(32)}`;
const ORD = `ord_${"c".repeat(32)}`;

function seat(id: string, status: SeatState["status"] = "available", priceCents = 1000): SeatState {
  const [section = "", row = "", number = "0"] = id.split("-");
  return { seatId: id, section, row, number: Number(number), priceCents, status };
}

const rowA = [1, 2, 3, 4, 5].map((n) => seat(`A-1-${n}`));

describe("router", () => {
  it("parses every route", () => {
    expect(parseRoute("")).toEqual({ name: "events" });
    expect(parseRoute("#/")).toEqual({ name: "events" });
    expect(parseRoute(`#/events/${EVT}`)).toEqual({ name: "event", eventId: EVT });
    expect(parseRoute(`#/checkout/${EVT}/${HLD}`)).toEqual({
      name: "checkout",
      eventId: EVT,
      holdId: HLD,
    });
    expect(parseRoute(`#/orders/${ORD}?utm=x`)).toEqual({ name: "order", orderId: ORD });
    expect(parseRoute("#/events/bogus")).toEqual({ name: "not_found", path: "/events/bogus" });
  });

  it("builds hrefs that parse back", () => {
    for (const route of [
      { name: "events" },
      { name: "event", eventId: EVT },
      { name: "checkout", eventId: EVT, holdId: HLD },
      { name: "order", orderId: ORD },
    ] as const) {
      expect(parseRoute(href(route))).toEqual(route);
    }
  });
});

describe("seat picker", () => {
  it("toggles available seats and totals them", () => {
    let state = createPicker([...rowA, seat("B-1-1", "available", 2500)], 3);
    state = toggleSeat(state, "A-1-1").state;
    state = toggleSeat(state, "B-1-1").state;
    expect(state.selected).toEqual(["A-1-1", "B-1-1"]);
    expect(selectionTotal(state)).toBe(3500);
    state = toggleSeat(state, "A-1-1").state;
    expect(state.selected).toEqual(["B-1-1"]);
  });

  it("refuses unavailable seats and enforces the limit", () => {
    let state = createPicker([seat("A-1-1", "sold"), ...rowA.slice(1)], 2);
    expect(toggleSeat(state, "A-1-1").error).toBe("unavailable");
    expect(toggleSeat(state, "Z-9-9").error).toBe("unavailable");
    state = toggleSeat(toggleSeat(state, "A-1-2").state, "A-1-3").state;
    const result = toggleSeat(state, "A-1-4");
    expect(result.error).toBe("limit");
    expect(result.state).toBe(state);
  });

  it("drops selected seats that were taken meanwhile", () => {
    const state = toggleSeat(toggleSeat(createPicker(rowA, 4), "A-1-1").state, "A-1-2").state;
    const { state: next, lost } = refreshSeats(state, [seat("A-1-1", "held"), ...rowA.slice(1)]);
    expect(lost).toEqual(["A-1-1"]);
    expect(next.selected).toEqual(["A-1-2"]);
  });

  it("groups seats into sorted rows", () => {
    const rows = groupRows([seat("A-1-3"), seat("B-2-1"), seat("A-1-1")]);
    expect(rows.map((r) => [r.section, r.row, r.seats.map((s) => s.number)])).toEqual([
      ["A", "1", [1, 3]],
      ["B", "2", [1]],
    ]);
  });

  it("orders rows by the venue layout when given", () => {
    const layout = {
      sections: [
        {
          id: "Z",
          name: "Front",
          rows: [
            { label: "2", seats: 1 },
            { label: "1", seats: 1 },
          ],
        },
        { id: "A", name: "Back", rows: [{ label: "1", seats: 1 }] },
      ],
    };
    const rows = groupRows([seat("A-1-1"), seat("Z-1-1"), seat("Z-2-1")], layout);
    expect(rows.map((r) => `${r.section}-${r.row}`)).toEqual(["Z-2", "Z-1", "A-1"]);
  });

  it("warns about stranded single seats", () => {
    const state = toggleSeat(toggleSeat(createPicker(rowA, 4), "A-1-2").state, "A-1-3").state;
    expect(strandedSeats(state)).toEqual(["A-1-1"]);
    const ok = toggleSeat(toggleSeat(createPicker(rowA, 4), "A-1-1").state, "A-1-2").state;
    expect(strandedSeats(ok)).toEqual([]);
  });
});

describe("order token store", () => {
  it("saves, replaces and caps saved orders", () => {
    const store = new OrderTokenStore(window.localStorage);
    window.localStorage.clear();
    store.save({ orderId: "o1", token: "t1", eventName: "E" });
    store.save({ orderId: "o1", token: "t2", eventName: "E" });
    expect(store.get("o1")?.token).toBe("t2");
    for (let i = 0; i < 30; i++) store.save({ orderId: `x${i}`, token: "t", eventName: "E" });
    expect(store.all()).toHaveLength(20);
    expect(store.get("o1")).toBeUndefined();
  });

  it("survives corrupted storage", () => {
    window.localStorage.setItem("cf-ticketing:orders", "{not json");
    expect(new OrderTokenStore(window.localStorage).all()).toEqual([]);
  });
});
