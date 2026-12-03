import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// note: configured without wrangler.jsonc so the proxy can be tested without a built dist/
export default defineConfig({
  plugins: [
    cloudflareTest({
      main: "./worker/index.ts",
      miniflare: {
        compatibilityDate: "2026-11-29",
        serviceBindings: {
          API: async (request) => {
            const url = new URL(request.url);
            return Response.json(
              {
                path: url.pathname,
                search: url.search,
                method: request.method,
                origin: request.headers.get("origin"),
                authorization: request.headers.get("authorization"),
                body: request.method === "GET" ? null : await request.text(),
              },
              {
                status: url.pathname === "/missing" ? 404 : 200,
                headers: { "x-request-id": "req-1" },
              },
            );
          },
          ASSETS: async (request) =>
            new Response(`asset:${new URL(request.url).pathname}`, {
              headers: { "content-type": "text/html" },
            }),
        },
      },
    }),
  ],
  test: { name: "web-integration", include: ["test/integration/**/*.test.ts"] },
});
