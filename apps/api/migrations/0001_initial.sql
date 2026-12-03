-- Migration number: 0001 	 initial schema

CREATE TABLE venues (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  address TEXT NOT NULL,
  timezone TEXT NOT NULL,
  capacity INTEGER NOT NULL,
  layout_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  venue_id TEXT NOT NULL REFERENCES venues (id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  currency TEXT NOT NULL,
  price_tiers_json TEXT NOT NULL,
  max_seats_per_order INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX events_status_starts_at ON events (status, starts_at);
CREATE INDEX events_venue_id ON events (venue_id);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES events (id),
  hold_id TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL,
  charge_id TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX orders_event_id_status ON orders (event_id, status);
CREATE INDEX orders_email ON orders (email);

CREATE TABLE order_items (
  order_id TEXT NOT NULL REFERENCES orders (id),
  seat_id TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  PRIMARY KEY (order_id, seat_id)
);

CREATE TABLE tickets (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders (id),
  event_id TEXT NOT NULL REFERENCES events (id),
  seat_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'valid',
  qr_payload TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  issued_at TEXT NOT NULL,
  checked_in_at TEXT,
  UNIQUE (order_id, seat_id)
);

CREATE INDEX tickets_event_id ON tickets (event_id);
