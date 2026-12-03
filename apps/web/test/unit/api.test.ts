import { describe, expect, it } from "vitest";
import { ApiClient, ApiClientError } from "../../src/api.ts";

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { fn, calls };
}

describe("ApiClient", () => {
  it("prefixes the base path and sends JSON", async () => {
    const { fn, calls } = fakeFetch(() =>
      Response.json({ hold: { holdId: "h" } }, { status: 201 }),
    );
    const client = new ApiClient("/api/", fn);
    await client.createHold("evt_1", ["A-1-1"]);
    expect(calls[0]?.url).toBe("/api/v1/events/evt_1/holds");
    expect(calls[0]?.init.method).toBe("POST");
    expect(new Headers(calls[0]?.init.headers).get("content-type")).toBe("application/json");
    expect(calls[0]?.init.body).toBe(JSON.stringify({ seatIds: ["A-1-1"] }));
  });

  it("sends order tokens as bearer auth", async () => {
    const { fn, calls } = fakeFetch(() => Response.json({ order: {} }));
    await new ApiClient("/api", fn).getOrder("ord_1", "tok");
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe("Bearer tok");
  });

  it("maps API errors", async () => {
    const { fn } = fakeFetch(() =>
      Response.json(
        { error: { code: "seats_unavailable", message: "taken", details: { seatIds: ["A-1-1"] } } },
        { status: 409 },
      ),
    );
    const error = await new ApiClient("/api", fn)
      .createHold("e", ["A-1-1"])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({
      status: 409,
      code: "seats_unavailable",
      details: { seatIds: ["A-1-1"] },
    });
  });

  it("handles non-JSON failures and network errors", async () => {
    const html = fakeFetch(() => new Response("<h1>Bad gateway</h1>", { status: 502 }));
    await expect(new ApiClient("/api", html.fn).listEvents()).rejects.toMatchObject({
      status: 502,
      code: "http_error",
    });
    const offline = new ApiClient("/api", () => Promise.reject(new TypeError("Failed to fetch")));
    await expect(offline.listEvents()).rejects.toMatchObject({ status: 0, code: "network_error" });
  });
});
