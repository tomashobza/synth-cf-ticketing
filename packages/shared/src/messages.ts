import * as v from "valibot";
import { CURRENCIES } from "./money.ts";

const Base = {
  messageId: v.pipe(v.string(), v.minLength(1)),
  email: v.pipe(v.string(), v.email()),
  customerName: v.string(),
  orderId: v.string(),
  event: v.object({
    id: v.string(),
    name: v.string(),
    startsAt: v.string(),
    venueName: v.string(),
  }),
};

export const OrderConfirmedMessageSchema = v.object({
  type: v.literal("order.confirmed"),
  ...Base,
  amountCents: v.number(),
  currency: v.picklist(CURRENCIES),
  tickets: v.array(
    v.object({ ticketId: v.string(), seatLabel: v.string(), qrPayload: v.string() }),
  ),
});

export const OrderFailedMessageSchema = v.object({
  type: v.literal("order.failed"),
  ...Base,
  reason: v.string(),
});

export const OrderRefundedMessageSchema = v.object({
  type: v.literal("order.refunded"),
  ...Base,
  amountCents: v.number(),
  currency: v.picklist(CURRENCIES),
});

export const EventCancelledMessageSchema = v.object({
  type: v.literal("event.cancelled"),
  ...Base,
});

export const NotificationMessageSchema = v.variant("type", [
  OrderConfirmedMessageSchema,
  OrderFailedMessageSchema,
  OrderRefundedMessageSchema,
  EventCancelledMessageSchema,
]);

export type NotificationMessage = v.InferOutput<typeof NotificationMessageSchema>;
export type NotificationType = NotificationMessage["type"];
