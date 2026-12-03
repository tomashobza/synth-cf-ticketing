import { type Role, verifyToken } from "@cf-ticketing/shared";
import type { MiddlewareHandler } from "hono";
import { ApiError } from "./errors.ts";
import type { AppEnv } from "./types.ts";

/** Parses an optional bearer token; a present-but-invalid token is always an error. */
export const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header("authorization");
  if (!header) {
    c.set("auth", null);
    return next();
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match?.[1]) throw new ApiError(401, "invalid_token", "malformed Authorization header");
  const result = await verifyToken(c.env.API_TOKEN_SECRET, match[1]);
  if (!result.ok)
    throw new ApiError(401, "invalid_token", `token ${result.error.replaceAll("_", " ")}`);
  c.set("auth", result.claims);
  return next();
};

export function requireRole(...roles: Role[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const auth = c.get("auth");
    if (!auth) throw new ApiError(401, "unauthenticated", "authentication required");
    if (!roles.includes(auth.role))
      throw new ApiError(403, "forbidden", `requires role ${roles.join(" or ")}`);
    return next();
  };
}

/** Customers may only read their own order; admins may read any. */
export function assertOrderAccess(auth: AppEnv["Variables"]["auth"], orderId: string): void {
  if (!auth) throw new ApiError(401, "unauthenticated", "order token required");
  if (auth.role === "admin") return;
  if (auth.role === "customer" && auth.sub === orderId) return;
  throw new ApiError(403, "forbidden", "token does not grant access to this order");
}
