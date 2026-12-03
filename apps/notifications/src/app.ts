import { type TokenClaims, verifyToken } from "@cf-ticketing/shared";
import { Hono } from "hono";
import * as v from "valibot";
import { getDeadLetter, getDelivery, listDeadLetters, markReplayed } from "./deliveries.ts";
import { listOutbox } from "./mail/fake.ts";

type AppEnv = { Bindings: Env; Variables: { auth: TokenClaims } };

export const app = new Hono<AppEnv>();

const error = (code: string, message: string) => ({ error: { code, message } });

app.get("/health", (c) => c.json({ ok: true }));

app.use("/v1/*", async (c, next) => {
  const token = /^Bearer\s+(\S+)$/i.exec(c.req.header("authorization") ?? "")?.[1];
  if (!token) return c.json(error("unauthenticated", "authentication required"), 401);
  const result = await verifyToken(c.env.API_TOKEN_SECRET, token);
  if (!result.ok)
    return c.json(error("invalid_token", `token ${result.error.replaceAll("_", " ")}`), 401);
  if (result.claims.role !== "admin") return c.json(error("forbidden", "requires role admin"), 403);
  c.set("auth", result.claims);
  return next();
});

const Limit = v.optional(
  v.pipe(v.string(), v.regex(/^\d+$/), v.transform(Number), v.minValue(1), v.maxValue(200)),
  "50",
);

app.get("/v1/outbox", async (c) => {
  const query = v.safeParse(v.object({ to: v.optional(v.string()), limit: Limit }), c.req.query());
  if (!query.success) return c.json(error("validation_failed", "invalid query"), 422);
  if (c.env.MAIL_PROVIDER !== "fake")
    return c.json(error("not_available", "outbox only exists for the fake provider"), 404);
  return c.json({ messages: await listOutbox(c.env.DB, query.output) });
});

app.get("/v1/deliveries/:messageId", async (c) => {
  const delivery = await getDelivery(c.env.DB, c.req.param("messageId"));
  if (!delivery) return c.json(error("not_found", "delivery not found"), 404);
  return c.json({ delivery });
});

app.get("/v1/dead-letters", async (c) => {
  const query = v.safeParse(
    v.object({ limit: Limit, includeReplayed: v.optional(v.picklist(["true", "false"]), "false") }),
    c.req.query(),
  );
  if (!query.success) return c.json(error("validation_failed", "invalid query"), 422);
  const deadLetters = await listDeadLetters(c.env.DB, {
    limit: query.output.limit,
    includeReplayed: query.output.includeReplayed === "true",
  });
  return c.json({ deadLetters });
});

app.post("/v1/dead-letters/:id/replay", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id <= 0)
    return c.json(error("not_found", "dead letter not found"), 404);
  const letter = await getDeadLetter(c.env.DB, id);
  if (!letter) return c.json(error("not_found", "dead letter not found"), 404);
  if (!(await markReplayed(c.env.DB, id)))
    return c.json(error("already_replayed", "dead letter was already replayed"), 409);
  await c.env.NOTIFICATIONS.send(letter.body, { contentType: "json" });
  return c.json({ replayed: id }, 202);
});

app.notFound((c) => c.json(error("not_found", "route not found"), 404));
