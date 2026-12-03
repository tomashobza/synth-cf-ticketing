import type {
  Availability,
  EventSummary,
  Hold,
  Order,
  Ticket,
  TicketedEvent,
  VenueLayout,
} from "@cf-ticketing/shared";

export interface EventDetail {
  event: Omit<TicketedEvent, "createdAt" | "updatedAt">;
  venue: {
    id: string;
    name: string;
    city: string;
    address: string;
    timezone: string;
    layout: VenueLayout;
  };
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown> | undefined;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class ApiClient {
  private readonly base: string;
  private readonly fetchImpl: FetchLike;

  constructor(base = "/api", fetchImpl: FetchLike = (input, init) => fetch(input, init)) {
    this.base = base.replace(/\/$/, "");
    this.fetchImpl = fetchImpl;
  }

  private async request<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined) headers.set("content-type", "application/json");
    if (init.token) headers.set("authorization", `Bearer ${init.token}`);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, { ...init, headers });
    } catch {
      throw new ApiClientError(
        0,
        "network_error",
        "Could not reach the server. Check your connection.",
      );
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // non-JSON error pages fall through to the generic error below
    }
    if (!res.ok) {
      const err = (
        json as {
          error?: { code?: string; message?: string; details?: Record<string, unknown> };
        } | null
      )?.error;
      throw new ApiClientError(
        res.status,
        err?.code ?? "http_error",
        err?.message ?? `Request failed (${res.status})`,
        err?.details,
      );
    }
    return json as T;
  }

  listEvents(): Promise<{ events: EventSummary[] }> {
    return this.request("/v1/events");
  }

  getEvent(id: string): Promise<EventDetail> {
    return this.request(`/v1/events/${encodeURIComponent(id)}`);
  }

  availability(id: string): Promise<Availability> {
    return this.request(`/v1/events/${encodeURIComponent(id)}/availability`);
  }

  createHold(eventId: string, seatIds: string[]): Promise<{ hold: Hold }> {
    return this.request(`/v1/events/${encodeURIComponent(eventId)}/holds`, {
      method: "POST",
      body: JSON.stringify({ seatIds }),
    });
  }

  getHold(eventId: string, holdId: string): Promise<{ hold: Hold }> {
    return this.request(
      `/v1/events/${encodeURIComponent(eventId)}/holds/${encodeURIComponent(holdId)}`,
    );
  }

  releaseHold(eventId: string, holdId: string): Promise<{ hold: Hold }> {
    return this.request(
      `/v1/events/${encodeURIComponent(eventId)}/holds/${encodeURIComponent(holdId)}`,
      {
        method: "DELETE",
      },
    );
  }

  createOrder(input: {
    eventId: string;
    holdId: string;
    email: string;
    customerName: string;
    paymentToken: string;
  }): Promise<{ order: Order; orderToken: string }> {
    return this.request("/v1/orders", { method: "POST", body: JSON.stringify(input) });
  }

  getOrder(orderId: string, token: string): Promise<{ order: Order }> {
    return this.request(`/v1/orders/${encodeURIComponent(orderId)}`, { token });
  }

  getTickets(orderId: string, token: string): Promise<{ tickets: Ticket[] }> {
    return this.request(`/v1/orders/${encodeURIComponent(orderId)}/tickets`, { token });
  }
}
