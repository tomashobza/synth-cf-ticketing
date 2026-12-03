import type { NotificationMessage } from "@cf-ticketing/shared";
import { firstName, formatEventDate, price } from "./format.ts";
import { html, layout } from "./html.ts";

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface RenderContext {
  publicBaseUrl: string;
}

const FOOTER = "You are receiving this email because you bought tickets on cf-ticketing.";

function orderUrl(ctx: RenderContext, orderId: string): string {
  return `${ctx.publicBaseUrl.replace(/\/$/, "")}/#/orders/${encodeURIComponent(orderId)}`;
}

export function render(message: NotificationMessage, ctx: RenderContext): RenderedEmail {
  switch (message.type) {
    case "order.confirmed":
      return orderConfirmed(message, ctx);
    case "order.failed":
      return orderFailed(message, ctx);
    case "order.refunded":
      return orderRefunded(message, ctx);
    case "event.cancelled":
      return eventCancelled(message, ctx);
  }
}

type Of<T extends NotificationMessage["type"]> = Extract<NotificationMessage, { type: T }>;

function orderConfirmed(m: Of<"order.confirmed">, ctx: RenderContext): RenderedEmail {
  const when = formatEventDate(m.event.startsAt);
  const total = price(m.amountCents, m.currency);
  const count = m.tickets.length;
  const subject = `Your ${count === 1 ? "ticket" : `${count} tickets`} for ${m.event.name}`;
  const rows = m.tickets.map(
    (t) => html`<tr>
      <td style="padding:8px 0;border-bottom:1px solid #e4e7eb">${t.seatLabel}</td>
      <td style="padding:8px 0;border-bottom:1px solid #e4e7eb;font-family:monospace;font-size:11px">${t.qrPayload}</td>
    </tr>`,
  );
  const body = html`<h1 style="font-size:22px">You're going to ${m.event.name}!</h1>
    <p>Hi ${firstName(m.customerName)}, your order <strong>${m.orderId}</strong> is confirmed.</p>
    <p><strong>${when}</strong><br />${m.event.venueName}</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr><th align="left">Seat</th><th align="left">Ticket code</th></tr>
      ${rows}
    </table>
    <p>Total paid: <strong>${total}</strong></p>
    <p><a href="${orderUrl(ctx, m.orderId)}">View your tickets</a></p>`;
  const text = [
    `Hi ${firstName(m.customerName)},`,
    "",
    `Your order ${m.orderId} for ${m.event.name} is confirmed.`,
    `${when} at ${m.event.venueName}`,
    "",
    ...m.tickets.map((t) => `- ${t.seatLabel}: ${t.qrPayload}`),
    "",
    `Total paid: ${total}`,
    `View your tickets: ${orderUrl(ctx, m.orderId)}`,
  ].join("\n");
  return {
    subject,
    html: layout({
      title: subject,
      preheader: `${when} · ${m.event.venueName}`,
      body,
      footer: FOOTER,
    }),
    text,
  };
}

const FAILURE_COPY: Record<string, string> = {
  payment_declined: "your payment was declined by the card issuer",
  payment_unavailable: "our payment provider could not be reached",
  reserve_failed: "your seat hold expired before checkout finished",
  confirm_failed: "we could not confirm your seats",
};

export function describeFailure(reason: string): string {
  const key = reason.split(":")[0] ?? reason;
  return FAILURE_COPY[key] ?? "something went wrong during checkout";
}

function orderFailed(m: Of<"order.failed">, ctx: RenderContext): RenderedEmail {
  const subject = `We couldn't complete your order for ${m.event.name}`;
  const why = describeFailure(m.reason);
  const body = html`<h1 style="font-size:22px">Your order didn't go through</h1>
    <p>Hi ${firstName(m.customerName)}, we couldn't complete order <strong>${m.orderId}</strong> because ${why}.</p>
    <p>You have not been charged. The seats have been released, so you can try again.</p>
    <p><a href="${ctx.publicBaseUrl}">Browse events</a></p>`;
  const text = [
    `Hi ${firstName(m.customerName)},`,
    "",
    `We couldn't complete order ${m.orderId} for ${m.event.name} because ${why}.`,
    "You have not been charged. The seats have been released, so you can try again.",
  ].join("\n");
  return { subject, html: layout({ title: subject, preheader: why, body, footer: FOOTER }), text };
}

function orderRefunded(m: Of<"order.refunded">, _ctx: RenderContext): RenderedEmail {
  const amount = price(m.amountCents, m.currency);
  const subject = `Refund issued for ${m.event.name}`;
  const body = html`<h1 style="font-size:22px">Your refund is on its way</h1>
    <p>Hi ${firstName(m.customerName)}, we've refunded <strong>${amount}</strong> for order <strong>${m.orderId}</strong>.</p>
    <p>Your tickets for ${m.event.name} are no longer valid. Refunds usually appear within 5–10 business days.</p>`;
  const text = [
    `Hi ${firstName(m.customerName)},`,
    "",
    `We've refunded ${amount} for order ${m.orderId}.`,
    `Your tickets for ${m.event.name} are no longer valid. Refunds usually appear within 5-10 business days.`,
  ].join("\n");
  return {
    subject,
    html: layout({ title: subject, preheader: `${amount} refunded`, body, footer: FOOTER }),
    text,
  };
}

function eventCancelled(m: Of<"event.cancelled">, ctx: RenderContext): RenderedEmail {
  const when = formatEventDate(m.event.startsAt);
  const subject = `Cancelled: ${m.event.name}`;
  const body = html`<h1 style="font-size:22px">${m.event.name} has been cancelled</h1>
    <p>Hi ${firstName(m.customerName)}, we're sorry: the event on <strong>${when}</strong> at ${m.event.venueName} will not take place.</p>
    <p>Order <strong>${m.orderId}</strong> will be refunded in full and we'll email you when it's done.</p>
    <p><a href="${orderUrl(ctx, m.orderId)}">View your order</a></p>`;
  const text = [
    `Hi ${firstName(m.customerName)},`,
    "",
    `${m.event.name} on ${when} at ${m.event.venueName} has been cancelled.`,
    `We'll refund order ${m.orderId} and email you when it's done.`,
  ].join("\n");
  return {
    subject,
    html: layout({ title: subject, preheader: "Event cancelled", body, footer: FOOTER }),
    text,
  };
}
