import * as v from "valibot";
import { VenueLayoutSchema } from "./layout.ts";
import { CURRENCIES } from "./money.ts";

export const MAX_SEATS_PER_HOLD = 10;

const Name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120));

const TimeZone = v.pipe(
  v.string(),
  v.check((tz) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "unknown IANA time zone"),
);

const IsoTimestamp = v.pipe(v.string(), v.isoTimestamp("must be an ISO 8601 timestamp"));

const Cents = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10_000_000));

export const CreateVenueSchema = v.object({
  name: Name,
  city: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  address: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200)),
  timezone: TimeZone,
  layout: VenueLayoutSchema,
});
export type CreateVenueInput = v.InferOutput<typeof CreateVenueSchema>;

export const UpdateVenueSchema = v.pipe(
  v.partial(
    v.object({
      name: Name,
      city: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
      address: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200)),
      timezone: TimeZone,
      layout: VenueLayoutSchema,
    }),
  ),
  v.check((o) => Object.keys(o).length > 0, "at least one field is required"),
);
export type UpdateVenueInput = v.InferOutput<typeof UpdateVenueSchema>;

const PriceTiers = v.pipe(
  v.record(v.pipe(v.string(), v.regex(/^[A-Z0-9]{1,8}$/)), Cents),
  v.check((r) => Object.keys(r).length > 0, "at least one price tier is required"),
);

export const CreateEventSchema = v.pipe(
  v.object({
    venueId: v.pipe(v.string(), v.regex(/^ven_[0-9a-f]{32}$/, "invalid venue id")),
    name: Name,
    description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(2000)), ""),
    startsAt: IsoTimestamp,
    endsAt: IsoTimestamp,
    currency: v.picklist(CURRENCIES),
    priceTiers: PriceTiers,
    maxSeatsPerOrder: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_SEATS_PER_HOLD)),
      8,
    ),
  }),
  v.forward(
    v.check((e) => Date.parse(e.endsAt) > Date.parse(e.startsAt), "endsAt must be after startsAt"),
    ["endsAt"],
  ),
);
export type CreateEventInput = v.InferOutput<typeof CreateEventSchema>;

export const UpdateEventSchema = v.pipe(
  v.partial(
    v.object({
      name: Name,
      description: v.pipe(v.string(), v.trim(), v.maxLength(2000)),
      startsAt: IsoTimestamp,
      endsAt: IsoTimestamp,
      priceTiers: PriceTiers,
      maxSeatsPerOrder: v.pipe(
        v.number(),
        v.integer(),
        v.minValue(1),
        v.maxValue(MAX_SEATS_PER_HOLD),
      ),
    }),
  ),
  v.check((o) => Object.keys(o).length > 0, "at least one field is required"),
);
export type UpdateEventInput = v.InferOutput<typeof UpdateEventSchema>;

export const CreateHoldSchema = v.object({
  seatIds: v.pipe(
    v.array(
      v.pipe(
        v.string(),
        v.regex(/^[A-Z0-9]{1,8}-[A-Z0-9]{1,4}-[1-9][0-9]{0,2}$/, "invalid seat id"),
      ),
    ),
    v.minLength(1, "select at least one seat"),
    v.maxLength(MAX_SEATS_PER_HOLD, `at most ${MAX_SEATS_PER_HOLD} seats per hold`),
    v.check((ids) => new Set(ids).size === ids.length, "seat ids must be unique"),
  ),
});
export type CreateHoldInput = v.InferOutput<typeof CreateHoldSchema>;

export const CreateOrderSchema = v.object({
  eventId: v.pipe(v.string(), v.regex(/^evt_[0-9a-f]{32}$/, "invalid event id")),
  holdId: v.pipe(v.string(), v.regex(/^hld_[0-9a-f]{32}$/, "invalid hold id")),
  email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email(), v.maxLength(254)),
  customerName: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120)),
  paymentToken: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
});
export type CreateOrderInput = v.InferOutput<typeof CreateOrderSchema>;

export const VerifyTicketSchema = v.object({
  qr: v.pipe(v.string(), v.minLength(1), v.maxLength(500)),
  checkIn: v.optional(v.boolean(), true),
});
export type VerifyTicketInput = v.InferOutput<typeof VerifyTicketSchema>;

export const RefundOrderSchema = v.object({
  reason: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500)), "requested_by_admin"),
});

export const ListQuerySchema = v.object({
  limit: v.optional(
    v.pipe(v.string(), v.regex(/^\d+$/), v.transform(Number), v.minValue(1), v.maxValue(100)),
    "20",
  ),
  cursor: v.optional(v.pipe(v.string(), v.maxLength(200))),
});

export const IssueTokenSchema = v.object({
  sub: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  role: v.picklist(["admin", "scanner"]),
  ttlSeconds: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(60), v.maxValue(90 * 86400)),
    86400,
  ),
});
