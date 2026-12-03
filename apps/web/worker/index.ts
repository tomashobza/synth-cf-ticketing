const API_PREFIX = "/api";

/** Hop-by-hop and spoofable headers that must not be forwarded to the API worker. */
const STRIPPED_REQUEST_HEADERS = [
  "connection",
  "keep-alive",
  "x-forwarded-host",
  "cf-connecting-ip",
];

export function toApiRequest(request: Request): Request {
  const url = new URL(request.url);
  const path = url.pathname.slice(API_PREFIX.length) || "/";
  const target = new URL(`${path}${url.search}`, "https://api.internal");
  const headers = new Headers(request.headers);
  for (const name of STRIPPED_REQUEST_HEADERS) headers.delete(name);
  // same-origin requests from the SPA don't need CORS on the API side
  headers.delete("origin");
  return new Request(target, {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? null : request.body,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === API_PREFIX || url.pathname.startsWith(`${API_PREFIX}/`)) {
      try {
        const response = await env.API.fetch(toApiRequest(request));
        const headers = new Headers(response.headers);
        headers.set("x-served-by", "cf-ticketing-web");
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      } catch {
        return Response.json(
          { error: { code: "api_unavailable", message: "API is unavailable" } },
          { status: 502 },
        );
      }
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
