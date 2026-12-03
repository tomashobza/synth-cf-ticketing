import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker, { toApiRequest } from "../../worker/index.ts";

describe("web worker", () => {
  it("proxies /api/* to the API service with the prefix stripped", async () => {
    const res = await SELF.fetch("https://tickets.test/api/v1/events?limit=5", {
      headers: { origin: "https://tickets.test", authorization: "Bearer abc" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("x-served-by")).toBe("cf-ticketing-web");
    expect(res.headers.get("x-request-id")).toBe("req-1");
    expect(await res.json()).toEqual({
      path: "/v1/events",
      search: "?limit=5",
      method: "GET",
      origin: null,
      authorization: "Bearer abc",
      body: null,
    });
  });

  it("forwards request bodies and upstream status codes", async () => {
    const res = await SELF.fetch("https://tickets.test/api/missing", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ seatIds: ["A-1-1"] }),
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ method: "POST", body: '{"seatIds":["A-1-1"]}' });
  });

  it("answers 502 when the API binding throws", async () => {
    const failing = {
      API: { fetch: () => Promise.reject(new Error("connection reset")) },
      ASSETS: { fetch: () => Promise.resolve(new Response("unused")) },
    } as unknown as Env;
    const res = await worker.fetch(new Request("https://tickets.test/api/v1/events"), failing);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: { code: "api_unavailable", message: "API is unavailable" },
    });
  });

  it("serves everything else from static assets", async () => {
    const res = await SELF.fetch("https://tickets.test/events/123");
    expect(await res.text()).toBe("asset:/events/123");
    const lookalike = await SELF.fetch("https://tickets.test/apiary");
    expect(await lookalike.text()).toBe("asset:/apiary");
  });

  it("maps the bare /api path to the API root", () => {
    expect(new URL(toApiRequest(new Request("https://x.test/api")).url).pathname).toBe("/");
  });
});
