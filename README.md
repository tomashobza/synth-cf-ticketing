# cf-ticketing

An event ticketing platform built on the Cloudflare Developer Platform. Organisers define venues
with seat maps and publish events; fans browse events, pick seats, and check out; tickets are
issued as signed QR payloads and emailed; gate staff scan tickets at the door.

Everything runs locally on workerd/Miniflare. No Cloudflare account, secrets, or third-party
services are needed: payments and email go through provider interfaces with fake implementations.

## Architecture

```
                 ┌──────────────────────────────┐
 browser ──────► │ apps/web  (Worker + assets)  │  Vite SPA: event list, seat picker, checkout
                 │  /api/* ──service binding──┐ │
                 └────────────────────────────┼─┘
                                              ▼
                 ┌──────────────────────────────────────────────────────────┐
                 │ apps/api  (Hono Worker)                                   │
                 │   REST: venues / events / holds / orders / scan / admin  │
                 │   D1 ─ venues, events, orders, order_items, tickets      │
                 │   KV ─ public listing + event detail cache               │
                 │   DO ─ EventInventory (one per event, SQLite storage)    │
                 │   Workflow ─ CheckoutWorkflow                            │
                 │   R2 ─ ticket JSON documents                             │
                 │   Cron ─ reconcile orders whose workflow died            │
                 └───────────────┬──────────────────────────────────────────┘
                                 │ Queue: ticketing-notifications
                                 ▼
                 ┌──────────────────────────────────────────────┐
                 │ apps/notifications  (Queue consumer Worker)   │
                 │   renders templates, sends via MailProvider   │
                 │   D1 ─ delivery log, dead letters, outbox     │
                 │   DLQ: ticketing-notifications-dlq            │
                 └──────────────────────────────────────────────┘
```

| Path                 | What it is                                                                                                                                                                                                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared`    | Domain types, valibot schemas, seat-map layout helpers, money, HMAC token + ticket QR signing, queue message schemas, structured logger. Used by all three apps.                                                                                                                                      |
| `apps/api`           | Hono Worker. Routes in `src/routes`, D1 repositories in `src/db`, KV cache in `src/cache`, the `EventInventory` Durable Object in `src/inventory`, `CheckoutWorkflow` and ticket issuing in `src/checkout`, payment provider interface + fake in `src/payments`. Migrations in `apps/api/migrations`. |
| `apps/notifications` | Queue consumer + small admin API (outbox, deliveries, dead letters, replay). Templates in `src/templates`, mail provider interface + fake in `src/mail`. Migrations in `apps/notifications/migrations`.                                                                                               |
| `apps/web`           | Plain TypeScript SPA built with Vite (`src/`) and a Worker (`worker/`) that serves the build via Workers static assets and proxies `/api/*` to the API over a service binding.                                                                                                                        |
| `scripts`            | `setup-dev.ts` (local secrets + migrations), `seed.ts` (demo data through the API).                                                                                                                                                                                                                   |
| `e2e`                | End-to-end suite that boots all three Workers with `wrangler dev` and drives a real purchase.                                                                                                                                                                                                         |

### Seat holds and double-booking

Each event has one `EventInventory` Durable Object holding the seat map, holds, and hold/seat
membership in its SQLite storage. Every state change (hold, release, reserve, confirm, release
order, expire) runs inside one synchronous `transactionSync` with no `await` between the
availability check and the write, so concurrent requests for the same seat are serialised by the
object and exactly one wins. Holds carry an expiry; the DO keeps a single alarm pointed at the
earliest deadline and expires due holds when it fires (reads also expire lazily).

Hold lifecycle: `active` (browsing TTL, 10 min) → `reserved` (checkout TTL, 30 min, owned by an
order) → `confirmed` (seats `sold`), or → `released` / `expired` (seats back to `available`).

### Checkout workflow

`POST /v1/orders` validates the hold, writes a `pending` order to D1 (unique on `hold_id`), and
starts `CheckoutWorkflow` with the order id as instance id:

1. **reserve seats** – move the hold to `reserved` for this order (non-retryable if it expired).
2. **charge payment** – `PaymentProvider.charge` with idempotency key `order:<id>`. Transient
   provider errors throw and are retried with exponential backoff; declines throw
   `NonRetryableError`. Free orders skip the charge.
3. **confirm order** – confirm the hold in the DO (seats become `sold`), then compare-and-set the
   D1 order to `confirmed`.
4. **issue tickets** – deterministic ticket ids (hash of order + seat), HMAC-signed QR payload,
   JSON document in R2, `INSERT OR IGNORE` into D1, so retries are idempotent.
5. **enqueue confirmation** – send an `order.confirmed` message to the notifications queue.

Compensation: a failure in steps 1–3 refunds the charge if money moved, releases the seats,
marks the order `failed` with a reason (e.g. `payment_declined:card_declined`), voids any tickets,
and enqueues an `order.failed` email. A cron (`*/5 * * * *`) fails orders stuck in `pending` whose
workflow instance errored, was terminated, or never started.

### Notifications

The consumer validates each message, dedupes on `messageId` against the delivery log, renders the
template (HTML with escaping + plain text), and sends it. Transient provider errors call
`message.retry()` with exponential backoff; permanent errors are recorded and acked; malformed
bodies are parked as dead letters immediately. After `max_retries` the queue moves the message to
the DLQ, whose handler stores it in `dead_letters` with the last delivery error. Admins can list and
replay dead letters.

### Auth

API tokens are `cft1.<base64url claims>.<HMAC-SHA256>` signed with `API_TOKEN_SECRET` and verified
with `crypto.subtle.verify`. Roles: `admin` (all `/v1/admin/*`), `scanner` (`/v1/scan/verify`), and
`customer` (issued per order at checkout, can read only that order). Ticket QR payloads are signed
separately with `TICKET_SIGNING_SECRET`.

### API overview

| Method & path                                                  | Auth           | Purpose                                                         |
| -------------------------------------------------------------- | -------------- | --------------------------------------------------------------- |
| `GET /v1/events`                                               | –              | On-sale events (KV cached, `x-cache: HIT/MISS`)                 |
| `GET /v1/events/:id`                                           | –              | Event + venue layout (KV cached)                                |
| `GET /v1/events/:id/availability`                              | –              | Live seat states from the DO                                    |
| `POST /v1/events/:id/holds`                                    | –              | Hold seats (`409 seats_unavailable` lists contested seats)      |
| `GET/DELETE /v1/events/:id/holds/:holdId`                      | –              | Read / release a hold                                           |
| `POST /v1/orders`                                              | –              | Start checkout; returns `202` with the order and an order token |
| `GET /v1/orders/:id`, `/tickets`, `/tickets/:ticketId`         | customer/admin | Order status, tickets, R2 ticket document                       |
| `POST /v1/scan/verify`                                         | scanner/admin  | Verify and check in a QR payload                                |
| `POST/GET/PATCH /v1/admin/venues[/:id]`                        | admin          | Venue CRUD (layout locked once events are published)            |
| `POST/GET/PATCH /v1/admin/events[/:id]`, `/publish`, `/cancel` | admin          | Event lifecycle                                                 |
| `GET /v1/admin/orders[/:id]`, `POST /:id/refund`               | admin          | Orders, history, workflow status, refunds                       |
| `POST /v1/admin/tokens`                                        | admin          | Mint scanner/admin tokens                                       |

Notifications admin API (admin token): `GET /v1/outbox`, `GET /v1/deliveries/:messageId`,
`GET /v1/dead-letters`, `POST /v1/dead-letters/:id/replay`.

### Fake providers

Payment tokens understood by `FakePaymentProvider` (`apps/api/src/payments/fake.ts`):
`tok_visa` / `tok_mastercard` succeed; `tok_declined`, `tok_insufficient_funds`, `tok_expired_card`
decline permanently; `tok_flaky_<n>` fails transiently n times per order, then succeeds;
`tok_unavailable` always fails transiently.

Recipient plus-tags understood by `FakeMailProvider`: `+bounce` (permanent), `+tempfail`
(transient forever, ends in the DLQ), `+flaky` (transient twice, then delivered). Sent mail is
written to the `fake_outbox` table.

## Development

Requirements: Node 26 (`.nvmrc`) and pnpm 12 (`packageManager` in `package.json`, e.g. via
`corepack enable`). **No external services**: D1, KV, R2, Durable Objects, Workflows and Queues
are all simulated locally by workerd/Miniflare, and nothing needs Docker, Postgres, Redis or a
Cloudflare account.

Local ports (all in 8700–8799): web 8703 (Vite dev server 8704, preview 8705), api 8701,
notifications 8702, inspectors 8711–8713, e2e 8790–8791.

| Task                  | Command                          | Notes                                                                                                                                                    |
| --------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install               | `pnpm install --frozen-lockfile` |                                                                                                                                                          |
| Local setup           | `pnpm setup:dev`                 | Copies `.dev.vars.example` → `.dev.vars` and applies D1 migrations to `.wrangler/state`. Only needed for `pnpm dev`/`pnpm seed`; e2e does its own setup. |
| Lint                  | `pnpm lint`                      | Biome                                                                                                                                                    |
| Format check          | `pnpm format:check`              | Biome (`pnpm format` to fix)                                                                                                                             |
| Typecheck             | `pnpm typecheck`                 | `tsc --noEmit` in every package plus root scripts/configs                                                                                                |
| Generated types check | `pnpm types:check`               | `wrangler types --check` for each Worker (`pnpm types` regenerates `worker-configuration.d.ts`)                                                          |
| Unit tests            | `pnpm test:unit`                 | Vitest in Node / happy-dom; pure logic, templates, views                                                                                                 |
| Integration tests     | `pnpm test:integration`          | `@cloudflare/vitest-plugin` inside workerd: DO, Workflow, D1, KV, R2, Queues, cron                                                                       |
| E2E tests             | `pnpm test:e2e`                  | Builds the SPA, boots all three Workers with `wrangler dev` on :8790 with fresh local state, buys tickets end to end                                     |
| Build                 | `pnpm build`                     | Vite build of the SPA + `wrangler deploy --dry-run` for each Worker (bundles into `dist/`, deploys nothing)                                              |
| Run locally           | `pnpm dev`                       | All three Workers in one `wrangler dev` session; open http://localhost:8703                                                                              |
| Demo data             | `pnpm seed`                      | Run while `pnpm dev` is up                                                                                                                               |

Single Worker dev: `pnpm --filter @cf-ticketing/api dev` (port 8701, run
`pnpm --filter @cf-ticketing/api db:migrate:local` first). For frontend work with hot reload, run
the API on 8701 and `pnpm --filter @cf-ticketing/web dev` (Vite on 8704 proxies `/api` to 8701).

### Notes

- The integration tests use `@cloudflare/vitest-plugin`, the successor of
  `@cloudflare/vitest-pool-workers` (which is deprecated and pins an older wrangler).
- Generated `worker-configuration.d.ts` files are committed and created with
  `--include-runtime=false`; runtime types come from `@cloudflare/workers-types`.
- D1/KV ids in `wrangler.jsonc` are placeholders; real deploys would substitute provisioned ids
  and set secrets with `wrangler secret put`.

## License

MIT
