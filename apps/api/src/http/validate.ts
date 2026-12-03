import { formatIssues } from "@cf-ticketing/shared";
import type { Context } from "hono";
import * as v from "valibot";
import { ApiError, validationFailed } from "./errors.ts";

type AnySchema = v.GenericSchema<unknown, unknown>;

const MAX_BODY_BYTES = 256 * 1024;

export async function parseBody<S extends AnySchema>(
  c: Context,
  schema: S,
): Promise<v.InferOutput<S>> {
  const length = Number(c.req.header("content-length") ?? "0");
  if (length > MAX_BODY_BYTES)
    throw new ApiError(413, "payload_too_large", "request body is too large");
  const type = c.req.header("content-type") ?? "";
  if (!type.includes("application/json")) {
    throw new ApiError(415, "unsupported_media_type", "expected application/json");
  }
  let json: unknown;
  try {
    json = await c.req.json();
  } catch {
    throw new ApiError(400, "invalid_json", "request body is not valid JSON");
  }
  return parseValue(schema, json);
}

export function parseQuery<S extends AnySchema>(c: Context, schema: S): v.InferOutput<S> {
  return parseValue(schema, c.req.query());
}

export function parseValue<S extends AnySchema>(schema: S, value: unknown): v.InferOutput<S> {
  const result = v.safeParse(schema, value);
  if (!result.success) throw validationFailed(formatIssues(result.issues));
  return result.output;
}

export function requireIdParam(c: Context, name: string, prefix: string): string {
  const value = c.req.param(name) ?? "";
  if (!new RegExp(`^${prefix}_[0-9a-f]{32}$`).test(value)) {
    throw new ApiError(404, "not_found", `${name} not found`);
  }
  return value;
}
