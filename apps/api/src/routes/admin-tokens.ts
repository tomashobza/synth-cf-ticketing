import { IssueTokenSchema, issueToken } from "@cf-ticketing/shared";
import { Hono } from "hono";
import { requireRole } from "../http/auth.ts";
import type { AppEnv } from "../http/types.ts";
import { parseBody } from "../http/validate.ts";

export const adminTokenRoutes = new Hono<AppEnv>();

adminTokenRoutes.use("*", requireRole("admin"));

adminTokenRoutes.post("/", async (c) => {
  const input = await parseBody(c, IssueTokenSchema);
  const token = await issueToken(c.env.API_TOKEN_SECRET, input);
  return c.json(
    { token, role: input.role, sub: input.sub, expiresInSeconds: input.ttlSeconds },
    201,
  );
});
