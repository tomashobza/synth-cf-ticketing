import { describe, expect, it } from "vitest";
import { toBase64Url, utf8 } from "../src/encoding.ts";
import { issueToken, signTicketPayload, verifyTicketPayload, verifyToken } from "../src/signing.ts";

const SECRET = "test-secret-please-change";
const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);

describe("api tokens", () => {
  it("round-trips claims", async () => {
    const token = await issueToken(SECRET, {
      sub: "alice",
      role: "admin",
      ttlSeconds: 3600,
      now: NOW,
    });
    const result = await verifyToken(SECRET, token, NOW + 1000);
    expect(result).toEqual({
      ok: true,
      claims: { sub: "alice", role: "admin", iat: NOW / 1000, exp: NOW / 1000 + 3600 },
    });
  });

  it("rejects a token signed with another secret", async () => {
    const token = await issueToken("other", {
      sub: "alice",
      role: "admin",
      ttlSeconds: 3600,
      now: NOW,
    });
    expect(await verifyToken(SECRET, token, NOW)).toEqual({ ok: false, error: "bad_signature" });
  });

  it("rejects tampered payloads even when re-encoded", async () => {
    const token = await issueToken(SECRET, {
      sub: "bob",
      role: "scanner",
      ttlSeconds: 3600,
      now: NOW,
    });
    const [prefix, , sig] = token.split(".");
    const forged = toBase64Url(
      utf8(JSON.stringify({ sub: "bob", role: "admin", iat: NOW / 1000, exp: NOW / 1000 + 3600 })),
    );
    expect(await verifyToken(SECRET, `${prefix}.${forged}.${sig}`, NOW)).toEqual({
      ok: false,
      error: "bad_signature",
    });
  });

  it("rejects expired tokens", async () => {
    const token = await issueToken(SECRET, { sub: "a", role: "admin", ttlSeconds: 60, now: NOW });
    expect(await verifyToken(SECRET, token, NOW + 60_000)).toEqual({ ok: false, error: "expired" });
  });

  it("rejects tokens issued too far in the future", async () => {
    const token = await issueToken(SECRET, {
      sub: "a",
      role: "admin",
      ttlSeconds: 600,
      now: NOW + 300_000,
    });
    expect(await verifyToken(SECRET, token, NOW)).toEqual({ ok: false, error: "not_yet_valid" });
  });

  it.each(["", "abc", "cft1.x", "cft2.a.b", "cft1.!!!.sig", "cft1.a.b.c"])(
    "treats %j as malformed",
    async (token) => {
      const result = await verifyToken(SECRET, token, NOW);
      expect(result.ok).toBe(false);
    },
  );

  it("rejects a correctly signed payload with invalid claims", async () => {
    const { hmacSign } = await import("../src/signing.ts");
    const payload = toBase64Url(utf8(JSON.stringify({ sub: "a", role: "root", iat: 1, exp: 2 })));
    const sig = await hmacSign(SECRET, `cft1.${payload}`);
    expect(await verifyToken(SECRET, `cft1.${payload}.${sig}`, NOW)).toEqual({
      ok: false,
      error: "malformed",
    });
  });
});

describe("ticket QR payloads", () => {
  it("verifies its own signature", async () => {
    const qr = await signTicketPayload(SECRET, "tkt_1", "evt_1");
    expect(qr.startsWith("TKT1.tkt_1.evt_1.")).toBe(true);
    expect(await verifyTicketPayload(SECRET, qr)).toEqual({ ticketId: "tkt_1", eventId: "evt_1" });
  });

  it("rejects a payload moved to another event", async () => {
    const qr = await signTicketPayload(SECRET, "tkt_1", "evt_1");
    const sig = qr.split(".")[3];
    expect(await verifyTicketPayload(SECRET, `TKT1.tkt_1.evt_2.${sig}`)).toBeNull();
  });

  it("rejects garbage", async () => {
    expect(await verifyTicketPayload(SECRET, "hello")).toBeNull();
    expect(await verifyTicketPayload(SECRET, "TKT1.a.b.c.d")).toBeNull();
  });
});
