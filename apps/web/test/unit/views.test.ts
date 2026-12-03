import type { Availability, Hold, Order, SeatState, Ticket } from "@cf-ticketing/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiClient, ApiClientError, type EventDetail } from "../../src/api.ts";
import { mount, viewFor } from "../../src/app.ts";
import { OrderTokenStore } from "../../src/state/order-tokens.ts";
import { checkoutView } from "../../src/views/checkout.ts";
import type { AppContext } from "../../src/views/common.ts";
import { eventDetailView } from "../../src/views/event-detail.ts";
import { eventsListView } from "../../src/views/events-list.ts";
import { failureMessage, orderView } from "../../src/views/order.ts";

const EVT = `evt_${"a".repeat(32)}`;
const HLD = `hld_${"b".repeat(32)}`;
const ORD = `ord_${"c".repeat(32)}`;

const layout = { sections: [{ id: "A", name: "Stalls", rows: [{ label: "1", seats: 4 }] }] };

const detail: EventDetail = {
  event: {
    id: EVT,
    venueId: "ven_1",
    name: "Jazz Night",
    description: "Smooth",
    startsAt: "2026-09-01T19:00:00.000Z",
    endsAt: "2026-09-01T22:00:00.000Z",
    currency: "EUR",
    priceTiers: { A: 2000 },
    maxSeatsPerOrder: 2,
    status: "on_sale",
  },
  venue: {
    id: "ven_1",
    name: "Blue Room",
    city: "Prague",
    address: "Main 1",
    timezone: "Europe/Prague",
    layout,
  },
};

function seats(statuses: SeatState["status"][]): SeatState[] {
  return statuses.map((status, i) => ({
    seatId: `A-1-${i + 1}`,
    section: "A",
    row: "1",
    number: i + 1,
    priceCents: 2000,
    status,
  }));
}

function availability(statuses: SeatState["status"][]): Availability {
  return {
    eventId: EVT,
    onSale: true,
    counts: { available: 0, held: 0, sold: 0 },
    seats: seats(statuses),
  };
}

const hold: Hold = {
  holdId: HLD,
  eventId: EVT,
  seatIds: ["A-1-1", "A-1-2"],
  items: [
    { seatId: "A-1-1", priceCents: 2000 },
    { seatId: "A-1-2", priceCents: 2000 },
  ],
  status: "active",
  orderId: null,
  amountCents: 4000,
  expiresAt: "2026-01-01T00:10:00.000Z",
};

function order(status: Order["status"], failureReason: string | null = null): Order {
  return {
    id: ORD,
    eventId: EVT,
    holdId: HLD,
    email: "a@b.co",
    customerName: "A",
    status,
    amountCents: 4000,
    currency: "EUR",
    chargeId: null,
    failureReason,
    items: hold.items,
    createdAt: "",
    updatedAt: "",
  };
}

interface Harness {
  ctx: AppContext;
  api: Record<string, ReturnType<typeof vi.fn>>;
  navigate: ReturnType<typeof vi.fn>;
  tick(): void;
  setNow(ms: number): void;
}

function harness(): Harness {
  const timers: (() => void)[] = [];
  let now = Date.parse("2026-01-01T00:00:00.000Z");
  const api = {
    listEvents: vi.fn(),
    getEvent: vi.fn(async () => detail),
    availability: vi.fn(async () => availability(["available", "available", "sold", "available"])),
    createHold: vi.fn(async () => ({ hold })),
    getHold: vi.fn(async () => ({ hold })),
    releaseHold: vi.fn(async () => ({ hold: { ...hold, status: "released" } })),
    createOrder: vi.fn(async () => ({ order: order("pending"), orderToken: "otok" })),
    getOrder: vi.fn(),
    getTickets: vi.fn(),
  };
  const navigate = vi.fn();
  return {
    api,
    navigate,
    ctx: {
      api: api as unknown as ApiClient,
      orders: new OrderTokenStore(window.localStorage),
      navigate,
      now: () => now,
      setInterval: (fn) => {
        timers.push(fn);
        return () => {
          const i = timers.indexOf(fn);
          if (i >= 0) timers.splice(i, 1);
        };
      },
    },
    tick: () => {
      for (const fn of [...timers]) fn();
    },
    setNow: (ms) => {
      now = ms;
    },
  };
}

let root: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = '<main id="app"></main>';
  root = document.getElementById("app") as HTMLElement;
  window.localStorage.clear();
});

const seatButton = (id: string) => root.querySelector<HTMLButtonElement>(`[data-seat="${id}"]`);

describe("events list", () => {
  it("renders event cards with price ranges", async () => {
    const h = harness();
    h.api.listEvents?.mockResolvedValue({
      events: [
        {
          id: EVT,
          name: "Jazz Night",
          startsAt: "2026-09-01T19:00:00.000Z",
          venue: { id: "v", name: "Blue Room", city: "Prague" },
          currency: "EUR",
          minPriceCents: 1500,
          maxPriceCents: 4000,
        },
      ],
    });
    eventsListView(root, h.ctx);
    await vi.waitFor(() => expect(root.querySelectorAll(".event-card")).toHaveLength(1));
    expect(root.querySelector(".event-card a")?.getAttribute("href")).toBe(`#/events/${EVT}`);
    expect(root.querySelector(".price")?.textContent).toBe("€15.00 – €40.00");
  });

  it("shows empty and error states", async () => {
    const h = harness();
    h.api.listEvents?.mockResolvedValue({ events: [] });
    eventsListView(root, h.ctx);
    await vi.waitFor(() => expect(root.querySelector(".empty")).not.toBeNull());

    h.api.listEvents?.mockRejectedValue(new ApiClientError(503, "x", "Service down"));
    eventsListView(root, h.ctx);
    await vi.waitFor(() => expect(root.querySelector(".error")?.textContent).toBe("Service down"));
  });
});

describe("event detail and seat picker", () => {
  it("renders the seat map with statuses", async () => {
    eventDetailView(EVT)(root, harness().ctx);
    await vi.waitFor(() => expect(root.querySelectorAll(".seat")).toHaveLength(4));
    expect(seatButton("A-1-3")?.disabled).toBe(true);
    expect(seatButton("A-1-1")?.getAttribute("aria-label")).toBe(
      "Stalls, Row 1, Seat 1, €20.00, available",
    );
    expect(root.querySelector<HTMLButtonElement>("[data-action=hold]")?.disabled).toBe(true);
  });

  it("selects seats, enforces the limit and reserves", async () => {
    const h = harness();
    eventDetailView(EVT)(root, h.ctx);
    await vi.waitFor(() => expect(seatButton("A-1-1")).not.toBeNull());
    seatButton("A-1-1")?.click();
    seatButton("A-1-2")?.click();
    seatButton("A-1-4")?.click();
    expect(root.querySelector(".notice")?.textContent).toBe("You can select up to 2 seats.");
    expect(root.querySelector(".selection p")?.textContent).toBe("2 selected · €40.00");
    root.querySelector<HTMLButtonElement>("[data-action=hold]")?.click();
    await vi.waitFor(() => expect(h.navigate).toHaveBeenCalledWith(`#/checkout/${EVT}/${HLD}`));
    expect(h.api.createHold).toHaveBeenCalledWith(EVT, ["A-1-1", "A-1-2"]);
  });

  it("warns when a single seat would be stranded", async () => {
    eventDetailView(EVT)(root, harness().ctx);
    await vi.waitFor(() => expect(seatButton("A-1-2")).not.toBeNull());
    seatButton("A-1-2")?.click();
    expect(root.querySelector(".warning")?.textContent).toContain("A-1-1");
  });

  it("recovers when seats are taken during reservation", async () => {
    const h = harness();
    h.api.createHold?.mockRejectedValueOnce(
      new ApiClientError(409, "seats_unavailable", "taken", { seatIds: ["A-1-1"] }),
    );
    eventDetailView(EVT)(root, h.ctx);
    await vi.waitFor(() => expect(seatButton("A-1-1")).not.toBeNull());
    h.api.availability?.mockResolvedValue(availability(["held", "available", "sold", "available"]));
    seatButton("A-1-1")?.click();
    root.querySelector<HTMLButtonElement>("[data-action=hold]")?.click();
    await vi.waitFor(() => expect(seatButton("A-1-1")?.disabled).toBe(true));
    expect(root.querySelector(".selection p")?.textContent).toBe("0 selected · €0.00");
    expect(h.navigate).not.toHaveBeenCalled();
  });

  it("refreshes availability on an interval and stops after cleanup", async () => {
    const h = harness();
    const cleanup = eventDetailView(EVT)(root, h.ctx);
    await vi.waitFor(() => expect(seatButton("A-1-1")).not.toBeNull());
    h.api.availability?.mockResolvedValue(availability(["sold", "sold", "sold", "sold"]));
    h.tick();
    await vi.waitFor(() => expect(seatButton("A-1-4")?.disabled).toBe(true));
    cleanup();
    const calls = h.api.availability?.mock.calls.length;
    h.tick();
    expect(h.api.availability?.mock.calls.length).toBe(calls);
  });
});

describe("checkout", () => {
  it("shows the hold countdown and expires it", async () => {
    const h = harness();
    checkoutView(EVT, HLD)(root, h.ctx);
    await vi.waitFor(() =>
      expect(root.querySelector("[data-countdown]")?.textContent).toBe("10:00"),
    );
    expect(root.querySelectorAll(".hold-seats li")).toHaveLength(2);
    h.setNow(Date.parse(hold.expiresAt) + 1);
    h.tick();
    expect(root.querySelector("h1")?.textContent).toBe("Your hold expired");
  });

  it("validates the form before submitting", async () => {
    const h = harness();
    checkoutView(EVT, HLD)(root, h.ctx);
    await vi.waitFor(() => expect(root.querySelector("form")).not.toBeNull());
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(root.querySelector(".form-error")?.textContent).toContain("valid email");
    expect(h.api.createOrder).not.toHaveBeenCalled();
  });

  it("creates the order, stores the token and navigates", async () => {
    const h = harness();
    checkoutView(EVT, HLD)(root, h.ctx);
    await vi.waitFor(() => expect(root.querySelector("form")).not.toBeNull());
    const form = root.querySelector("form") as HTMLFormElement;
    (form.querySelector("[name=customerName]") as HTMLInputElement).value = "Ada";
    (form.querySelector("[name=email]") as HTMLInputElement).value = "ada@example.com";
    (form.querySelector("[name=paymentToken]") as HTMLSelectElement).value = "tok_declined";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(h.navigate).toHaveBeenCalledWith(`#/orders/${ORD}`));
    expect(h.api.createOrder).toHaveBeenCalledWith({
      eventId: EVT,
      holdId: HLD,
      customerName: "Ada",
      email: "ada@example.com",
      paymentToken: "tok_declined",
    });
    expect(h.ctx.orders.get(ORD)?.token).toBe("otok");
  });

  it("releases the hold on cancel", async () => {
    const h = harness();
    checkoutView(EVT, HLD)(root, h.ctx);
    await vi.waitFor(() => expect(root.querySelector(".secondary")).not.toBeNull());
    root.querySelector<HTMLButtonElement>(".secondary")?.click();
    await vi.waitFor(() => expect(h.navigate).toHaveBeenCalledWith(`#/events/${EVT}`));
    expect(h.api.releaseHold).toHaveBeenCalledWith(EVT, HLD);
  });

  it("refuses inactive holds", async () => {
    const h = harness();
    h.api.getHold?.mockResolvedValue({ hold: { ...hold, status: "expired" } });
    checkoutView(EVT, HLD)(root, h.ctx);
    await vi.waitFor(() =>
      expect(root.querySelector("h1")?.textContent).toBe("This hold is no longer active"),
    );
  });
});

describe("order status", () => {
  it("polls until confirmed and shows tickets", async () => {
    const h = harness();
    h.ctx.orders.save({ orderId: ORD, token: "otok", eventName: "Jazz Night" });
    const ticket: Ticket = {
      id: "tkt_1",
      orderId: ORD,
      eventId: EVT,
      seatId: "A-1-1",
      status: "valid",
      qrPayload: "TKT1.x",
      checkedInAt: null,
    };
    h.api.getOrder
      ?.mockResolvedValueOnce({ order: order("pending") })
      .mockResolvedValue({ order: order("confirmed") });
    h.api.getTickets?.mockResolvedValue({ tickets: [ticket] });
    orderView(ORD)(root, h.ctx);
    await vi.waitFor(() => expect(root.querySelector(".status.pending")).not.toBeNull());
    h.tick();
    await vi.waitFor(() => expect(root.querySelector(".status.confirmed")).not.toBeNull());
    expect(root.querySelector(".ticket code")?.textContent).toBe("TKT1.x");
    expect(h.api.getOrder).toHaveBeenCalledWith(ORD, "otok");
  });

  it("explains failures", async () => {
    const h = harness();
    h.ctx.orders.save({ orderId: ORD, token: "otok", eventName: "Jazz Night" });
    h.api.getOrder?.mockResolvedValue({ order: order("failed", "payment_declined:card_declined") });
    orderView(ORD)(root, h.ctx);
    await vi.waitFor(() =>
      expect(root.querySelector(".status.failed")?.textContent).toBe("Your card was declined."),
    );
    expect(failureMessage(null)).toBe("Checkout could not be completed.");
  });

  it("asks for the email link when the token is unknown", () => {
    orderView(ORD)(root, harness().ctx);
    expect(root.querySelector("h1")?.textContent).toBe("Order not found on this device");
  });
});

describe("app router", () => {
  it("swaps views on hash change and cleans up", async () => {
    const h = harness();
    h.api.listEvents?.mockResolvedValue({ events: [] });
    window.location.hash = "#/";
    const unmount = mount(root, window, h.ctx);
    await vi.waitFor(() => expect(root.querySelector("h1")?.textContent).toBe("Upcoming events"));
    window.location.hash = "#/nowhere";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await vi.waitFor(() => expect(root.querySelector("h1")?.textContent).toBe("Page not found"));
    unmount();
    expect(typeof viewFor("#/")).toBe("function");
  });
});
