import { errorFields, log } from "@cf-ticketing/shared";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { authenticate } from "./http/auth.ts";
import { ApiError } from "./http/errors.ts";
import type { AppEnv } from "./http/types.ts";
import { adminEventRoutes } from "./routes/admin-events.ts";
import { adminOrderRoutes } from "./routes/admin-orders.ts";
import { adminTokenRoutes } from "./routes/admin-tokens.ts";
import { adminVenueRoutes } from "./routes/admin-venues.ts";
import { orderRoutes } from "./routes/orders.ts";
import { publicEventRoutes } from "./routes/public-events.ts";
import { scanRoutes } from "./routes/scan.ts";

export const app = new Hono<AppEnv>();

app.use("*", async (c, next) => {
  const requestId = c.req.header("cf-ray") ?? crypto.randomUUID();
  c.set("requestId", requestId);
  await next();
  c.header("x-request-id", requestId);
});

app.use(
  "*",
  cors({
    origin: (origin, c) => {
      const allowed = (c.env as Env).CORS_ORIGINS.split(",").map((o) => o.trim());
      return allowed.includes(origin) ? origin : null;
    },
    allowHeaders: ["authorization", "content-type"],
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    exposeHeaders: ["x-request-id", "x-cache"],
    maxAge: 600,
  }),
);

app.use("*", authenticate);

app.get("/health", (c) => c.json({ ok: true }));

app.route("/v1/events", publicEventRoutes);
app.route("/v1/orders", orderRoutes);
app.route("/v1/scan", scanRoutes);
app.route("/v1/admin/venues", adminVenueRoutes);
app.route("/v1/admin/events", adminEventRoutes);
app.route("/v1/admin/orders", adminOrderRoutes);
app.route("/v1/admin/tokens", adminTokenRoutes);

app.notFound((c) => c.json({ error: { code: "not_found", message: "route not found" } }, 404));

app.onError((error, c) => {
  if (error instanceof ApiError) {
    return c.json(
      {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details ? { details: error.details } : {}),
        },
      },
      error.status,
    );
  }
  if (error instanceof HTTPException) {
    return c.json({ error: { code: "http_error", message: error.message } }, error.status);
  }
  log("error", "unhandled error", {
    requestId: c.get("requestId"),
    path: c.req.path,
    ...errorFields(error),
  });
  return c.json(
    { error: { code: "internal_error", message: "internal error", requestId: c.get("requestId") } },
    500,
  );
});
