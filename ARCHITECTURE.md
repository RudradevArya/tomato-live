# Tomato Live architecture

Tomato Live is one Fastify process. Postgres stores accounts, orders, offers, and payment events. Redis stores rider pins, last-seen times, pub/sub, rate limits, and the BullMQ dispatch queue. When an order becomes `READY`, the API only queues a job. A worker offers that order to a nearby rider. The customer watches status, rider location, and ETA on Server-Sent Events.

This document is the readable map. The diagrams were drawn from the code at commit `d44269c`.

| Artifact | What it shows |
|---|---|
| [Runtime diagram](docs/architecture/runtime.html) | Clients, API, JWT, Postgres, Redis, queue, worker, webhook, SSE, support |
| [Order lifecycle](docs/architecture/order-lifecycle.html) | `PLACED` → `DELIVERED`, cancel before pickup |
| [READY to tracking](docs/architecture/dispatch-sequence.html) | Queue, offer, accept, ping, SSE |
| [Tables](docs/architecture/schema.html) | `users`, `orders`, `offers`, `payment_events` |
| [Visual walkthrough](docs/architecture/tomato-live.html) | Runtime, lifecycle, dispatch races, ETA |

Static SVGs sit next to those HTML files.

## What the knowledge graph found

Understand Anything scanned 78 files and published a complete graph: 166 nodes, 637 edges, 8 layers, 11 tour steps.

| Layer | Role |
|---|---|
| API Layer | `src/main.ts`, `src/app.ts`, and the HTTP/SSE route modules |
| Domain Services | Order rules, dispatch, locations, tracking, payments, support |
| Shared Kernel | JWT, roles, config, errors, location schema, rate limit |
| Data Layer | Drizzle schema, client, SQL migrations, Drizzle snapshots |
| Infrastructure | Dockerfile and Compose services for app, Postgres, Redis |
| Tests | Vitest unit and integration files |
| Documentation | README, TRY walkthrough, planning notes |
| Configuration | package, TypeScript, pnpm, Vitest, Drizzle Kit, `.env.example` |

The tour starts at the README, then boot, auth, schema, orders, payments, dispatch, tracking, support, tests, and Docker.

## Runtime

![Tomato Live runtime](docs/architecture/runtime.svg)

`src/main.ts` loads config, runs migrations, and listens on port 3000. `buildApp` in `src/app.ts` wires JWT, Swagger at `/docs`, rate limiting, and every route module. The dispatch worker starts in the same process.

Protected routes check a bearer token, then the role. Rider routes also require the caller to be that rider, unless the caller is an admin.

Postgres is the source of truth for order status, payment, and assignment. Redis holds:

- `riders:locations` — GEO pins
- `riders:seen` — last ping time
- `order:<id>` — tracking pub/sub
- rate-limit and support-ask counters
- BullMQ job state

A rider with no ping for 60 seconds drops out of nearby search.

## Order lifecycle

![Order lifecycle](docs/architecture/order-lifecycle.svg)

Legal moves live in `src/modules/orders/orders.rules.ts`:

```text
PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED
PLACED / ACCEPTED / READY → CANCELLED
```

Guards in `changeOrderStatus`:

1. The caller must be allowed to set that status.
2. The jump must be legal.
3. `ACCEPTED` requires `paid = true`.
4. `PICKED_UP` and `DELIVERED` require the assigned rider, or an admin.
5. Cancel withdraws any pending offer.

Accepting an offer writes `orders.rider_id` and leaves the status at `READY`. Pickup is a later rider call.

Payment arrives on `POST /api/payments/webhook`. The handler checks HMAC-SHA256 over the raw body, rejects timestamps older than 5 minutes, and stores the event id so a replay is a no-op.

## Dispatch, tracking, and ETA

![READY to live tracking](docs/architecture/dispatch-sequence.svg)

1. Restaurant sets `READY`. The route enqueues BullMQ with `jobId = orderId`.
2. The worker loads the restaurant pin and searches Redis for riders within 20 km whose last ping is under 60 seconds old.
3. If ready orders outnumber nearby riders, surge widens the search to 30 km and prefers spare capacity. Otherwise the nearest rider wins.
4. The worker skips riders already offered this order, then inserts one `PENDING` offer. Two nearby `READY` orders from the same restaurant, with drops within 1.5 km, can be batched to one rider with room for both.
5. The rider polls `GET /api/riders/:id/offers` and accepts. The offer lasts 30 seconds. A late accept returns `OFFER_EXPIRED`.
6. After accept, the rider picks up, pings location, and delivers.
7. Each ping or status change rebuilds a tracking event and publishes it on `order:<id>`.

Accept locks the order row, then the offer, then the rider. Postgres also has a partial unique index: one `PENDING` offer per order.

`GET /api/orders/:id/track` is customer-or-admin only. It writes a `snapshot` immediately, then `update` events from Redis. A comment ping every 15 seconds keeps the stream open.

ETA is computed, not stored (`src/modules/tracking/eta.ts`):

- no rider → `null`
- before pickup → 10 minutes prep + rider to restaurant + restaurant to drop
- after pickup → rider to drop
- delivered or cancelled → `0`

Road time is Haversine distance × 1.3, at 22 km/h.

## Data model

![Tomato Live tables](docs/architecture/schema.svg)

| Table | What it holds |
|---|---|
| `users` | Role, optional email/password, restaurant pin, rider capacity |
| `orders` | Status, items, drop, payment flag, rider, timestamps, idempotency key |
| `offers` | Rider offer for an order, expiry, optional batch id |
| `payment_events` | Webhook event id, order, amount |

`orders` is unique on `(customer_id, idempotency_key)`. The same key with a different body is a conflict. Totals are stored in paise.

Rider location is not a Postgres column. Eval riders and live pings write Redis only.

## Support

`POST /api/support/ask` loads the live order, ETA, and a delay reason, then answers. If `LLM_API_KEY` is set, the model must call `get_order`. That tool returns only the caller's order facts, with a small token cap. If the key is empty or the model fails, a template answer is used. A customer can ask only about their own order. The response `status` always comes from the database.

Delay reasons: `PAYMENT_PENDING`, `RESTAURANT_PREP_DELAY`, `NO_RIDER_AVAILABLE`, `DELIVERY_IN_TRANSIT_DELAY`, `ON_TIME`.

## Design choices

- **One process.** API, worker, and SSE share one Node process. Local Compose runs app, Postgres, and Redis. Production adds Caddy for HTTPS.
- **Queue outside the request.** Matching can retry, expire, and recover after restart without holding the restaurant's `READY` call.
- **Locks plus a unique index.** Application locks stop double assignment. The pending-offer index is the database backstop.
- **Redis for moving data.** GEO search and pub/sub fit pings every few seconds. Durable order state stays in Postgres.
- **Grounded support.** The model cannot invent a status or ETA. Missing facts stay missing.

## How to read the code

1. `src/main.ts` and `src/app.ts` — boot and route wiring
2. `src/modules/orders/` — place, pay gate, status machine
3. `src/modules/dispatch/` — queue, offer, accept, batch, surge
4. `src/modules/riders/locations.ts` — GEO and 60-second offline rule
5. `src/modules/tracking/` — SSE, pub/sub, ETA
6. `src/modules/payments/` — signed webhook
7. `src/modules/support/` — facts, delay, optional model

Hands-on checks are in [docs/TRY.md](docs/TRY.md).
