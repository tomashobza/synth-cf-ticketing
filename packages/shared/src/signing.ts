import * as v from "valibot";
import { fromBase64Url, fromUtf8, toBase64Url, utf8 } from "./encoding.ts";

const keyCache = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keyCache.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
      "verify",
    ]);
    keyCache.set(secret, key);
  }
  return key;
}

export async function hmacSign(secret: string, message: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), utf8(message));
  return toBase64Url(new Uint8Array(sig));
}

/** Constant-time verification via WebCrypto rather than comparing strings. */
export async function hmacVerify(
  secret: string,
  message: string,
  signature: string,
): Promise<boolean> {
  const sig = fromBase64Url(signature);
  if (!sig) return false;
  return crypto.subtle.verify("HMAC", await hmacKey(secret), sig, utf8(message));
}

export const ROLES = ["admin", "scanner", "customer"] as const;
export type Role = (typeof ROLES)[number];

export const TokenClaimsSchema = v.object({
  sub: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  role: v.picklist(ROLES),
  iat: v.pipe(v.number(), v.integer()),
  exp: v.pipe(v.number(), v.integer()),
});
export type TokenClaims = v.InferOutput<typeof TokenClaimsSchema>;

const TOKEN_PREFIX = "cft1";

export interface IssueTokenOptions {
  sub: string;
  role: Role;
  ttlSeconds: number;
  now?: number;
}

/** Issues `cft1.<payload>.<sig>`; the prefix is part of the signed message so versions can't be swapped. */
export async function issueToken(secret: string, opts: IssueTokenOptions): Promise<string> {
  const iat = Math.floor((opts.now ?? Date.now()) / 1000);
  const claims: TokenClaims = { sub: opts.sub, role: opts.role, iat, exp: iat + opts.ttlSeconds };
  const payload = toBase64Url(utf8(JSON.stringify(claims)));
  const signed = `${TOKEN_PREFIX}.${payload}`;
  return `${signed}.${await hmacSign(secret, signed)}`;
}

export type TokenError = "malformed" | "bad_signature" | "expired" | "not_yet_valid";
export type VerifyResult = { ok: true; claims: TokenClaims } | { ok: false; error: TokenError };

const CLOCK_SKEW_SECONDS = 60;

export async function verifyToken(
  secret: string,
  token: string,
  now: number = Date.now(),
): Promise<VerifyResult> {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return { ok: false, error: "malformed" };
  const [prefix, payload, sig] = parts as [string, string, string];
  if (!(await hmacVerify(secret, `${prefix}.${payload}`, sig))) {
    return { ok: false, error: "bad_signature" };
  }
  const raw = fromBase64Url(payload);
  if (!raw) return { ok: false, error: "malformed" };
  let json: unknown;
  try {
    json = JSON.parse(fromUtf8(raw));
  } catch {
    return { ok: false, error: "malformed" };
  }
  const parsed = v.safeParse(TokenClaimsSchema, json);
  if (!parsed.success) return { ok: false, error: "malformed" };
  const nowSeconds = Math.floor(now / 1000);
  if (parsed.output.exp <= nowSeconds) return { ok: false, error: "expired" };
  if (parsed.output.iat > nowSeconds + CLOCK_SKEW_SECONDS)
    return { ok: false, error: "not_yet_valid" };
  return { ok: true, claims: parsed.output };
}

const QR_PREFIX = "TKT1";

/** QR payload printed on a ticket: `TKT1.<ticketId>.<eventId>.<sig>`. */
export async function signTicketPayload(
  secret: string,
  ticketId: string,
  eventId: string,
): Promise<string> {
  const body = `${QR_PREFIX}.${ticketId}.${eventId}`;
  return `${body}.${await hmacSign(secret, body)}`;
}

export async function verifyTicketPayload(
  secret: string,
  payload: string,
): Promise<{ ticketId: string; eventId: string } | null> {
  const parts = payload.trim().split(".");
  if (parts.length !== 4 || parts[0] !== QR_PREFIX) return null;
  const [prefix, ticketId, eventId, sig] = parts as [string, string, string, string];
  if (!(await hmacVerify(secret, `${prefix}.${ticketId}.${eventId}`, sig))) return null;
  return { ticketId, eventId };
}
