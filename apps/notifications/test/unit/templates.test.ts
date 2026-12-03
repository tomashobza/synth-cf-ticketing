import { describe, expect, it } from "vitest";
import { retryDelaySeconds } from "../../src/consumer.ts";
import { firstName, formatEventDate } from "../../src/templates/format.ts";
import { escapeHtml, html } from "../../src/templates/html.ts";
import { describeFailure, render } from "../../src/templates/index.ts";
import { cancelled, confirmed, failed, refunded } from "../fixtures.ts";

const ctx = { publicBaseUrl: "http://localhost:8703" };

describe("html escaping", () => {
  it("escapes every interpolation", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
    const inner = html`<b>${"<i>"}</b>`;
    expect(html`<p>${inner}${[inner, inner]}${42}</p>`.value).toBe(
      "<p><b>&lt;i&gt;</b><b>&lt;i&gt;</b><b>&lt;i&gt;</b>42</p>",
    );
  });
});

describe("render", () => {
  it("renders an order confirmation with every ticket", () => {
    const email = render(confirmed(), ctx);
    expect(email.subject).toBe("Your 2 tickets for Night <Shift>");
    expect(email.html).toContain("Night &lt;Shift&gt;");
    expect(email.html).not.toContain("Night <Shift>");
    expect(email.html).toContain("Roxy &amp; Co");
    expect(email.html).toContain("TKT1.tkt_2.evt_1.sig2");
    expect(email.html).toContain("€90.00");
    expect(email.html).toContain('href="http://localhost:8703/#/orders/ord_1"');
    expect(email.text).toContain("- Floor, Row A, Seat 1: TKT1.tkt_1.evt_1.sig1");
    expect(email.text).toContain("Hi Ada,");
  });

  it("uses the singular for one ticket", () => {
    const one = confirmed();
    one.tickets = one.tickets.slice(0, 1);
    expect(render(one, ctx).subject).toBe("Your ticket for Night <Shift>");
  });

  it("explains failures in plain language", () => {
    expect(render(failed(), ctx).text).toContain("declined by the card issuer");
    expect(describeFailure("reserve_failed:hold_not_active")).toBe(
      "your seat hold expired before checkout finished",
    );
    expect(describeFailure("mystery")).toBe("something went wrong during checkout");
  });

  it("renders refunds and cancellations", () => {
    expect(render(refunded(), ctx).html).toContain("$45.00");
    const email = render(cancelled(), ctx);
    expect(email.subject).toBe("Cancelled: Night <Shift>");
    expect(email.text).toContain("has been cancelled");
  });
});

describe("formatting", () => {
  it("formats event dates in UTC and tolerates garbage", () => {
    expect(formatEventDate("2026-09-01T19:00:00.000Z")).toContain("1 September 2026");
    expect(formatEventDate("not a date")).toBe("not a date");
  });

  it("extracts first names", () => {
    expect(firstName("  Ada   Lovelace ")).toBe("Ada");
    expect(firstName("")).toBe("there");
  });
});

describe("retryDelaySeconds", () => {
  it("backs off exponentially with a cap", () => {
    expect([1, 2, 3, 4].map(retryDelaySeconds)).toEqual([10, 20, 40, 80]);
    expect(retryDelaySeconds(20)).toBe(900);
    expect(retryDelaySeconds(0)).toBe(10);
  });
});
