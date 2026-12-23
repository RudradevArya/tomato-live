# Tomato Live: Dispatch and Tracking Backend

## Approach

One TypeScript codebase and one Docker image, run as two processes (`api` and `worker`). Postgres is the source of truth and enforces correctness. Redis handles speed: rider locations, the queue and realtime fan-out.

- **API:** Fastify, with Zod schemas that drive both validation and the OpenAPI docs at `/docs`
- **Data:** Postgres with Drizzle and SQL migrations
- **Redis:** GEO for locations, BullMQ for dispatch, pub/sub for tracking
- **Tests:** Vitest against real Postgres and Redis, because mocks cannot prove race safety

```mermaid
flowchart LR
  Client --> Caddy
  Caddy --> Api
  Provider[Payment webhook] --> Caddy
  Api -->|"orders, payments"| Postgres
  Api -->|"READY job"| Queue[BullMQ on Redis]
  Queue --> Worker
  Worker -->|"nearest riders"| Geo[Redis GEO]
  Worker -->|"offer in a transaction"| Postgres
  Api -->|"rider pings"| Geo
  Api -->|"events"| PubSub[Redis pub/sub]
  Worker -->|"events"| PubSub
  PubSub -->|"SSE"| Api
```

## Key design decisions

**Dispatch (M4, the core)**
- An offer reserves one capacity slot. Active orders plus pending offers can never exceed the rider's capacity.
- Dispatch and accept both lock the order row first, then one rider row. The fixed order avoids deadlocks.
- The database is the backstop: a partial unique index allows one pending offer per order, and a `CHECK` keeps rider load between 0 and capacity.
- Accept checks `expires_at` against the Postgres clock. A late accept gets `409 OFFER_EXPIRED`, even if the expiry job has not run yet.
- A delayed job moves an expired offer to the next rider. A sweeper runs every few seconds to recover orders whose job was lost in a crash.
- If no rider is free, the job retries with a wider radius, up to a limit.

**Orders and payments (M2, M6)**
- One transition table defines each legal move and which role may make it. All status changes go through it.
- `PICKED_UP` and `DELIVERED` are only for the assigned rider. Cancelling releases the rider's slot and any pending offer.
- Idempotency is a unique `(customer_id, idempotency_key)`. The same key with a different body is rejected.
- The webhook verifies the HMAC over the raw body in constant time, rejects timestamps older than 5 minutes, checks the amount, and stores each event ID once.
- Payment does not auto-accept the order. It unlocks the restaurant's `ACCEPTED` action.

**Locations and tracking (M3, M5)**
- Each ping overwrites the rider's position and last-seen time in Redis, with no Postgres write.
- Riders silent for 60 seconds are filtered out at query time, then removed by the sweeper.
- SSE sends a snapshot on connect, then status, location and ETA events, plus heartbeats.
- ETA is remaining preparation time plus the travel legs, using distance, a road factor and smoothed rider speed.

**AI support (M7)**
- The model can only call read-only tools, and the server fixes which customer's orders they can read.
- The response's `status` field comes from the database, not the model. A reply that contradicts it is replaced by a template.
- Delay reasons come from rules over order timestamps, such as payment pending, slow restaurant or no rider available. Admins see them at an ops endpoint.
- With no API key, or if the provider fails, templates answer from the same data.

## Code layout

- `src/modules/`: `auth`, `orders`, `payments`, `riders`, `dispatch`, `tracking`, `support`, `ops`, `eval`
- `src/shared/`: config, database, Redis, errors, auth guards
- `src/api.ts` and `src/worker.ts`: thin entry points
- `scripts/simulate.ts`: configurable load simulator
- `deploy/`: Compose and Caddy files

Each module keeps routes, business logic and queries apart. State transitions, ETA, scoring and signatures are pure functions with unit tests.

## Branches

Each branch becomes a small PR with passing CI and conventional commits (`feat:`, `test:`, `docs:`). PRs are merged without squashing, so the commit history stays readable.

1. `chore/foundation`: tooling, config, error format, health check, Docker Compose, CI
2. `feat/auth-and-eval-actors`: JWT roles, eval endpoint
3. `feat/orders`: state machine, idempotency
4. `feat/payments-webhook`
5. `chore/deploy`: live URL early, then deployed on every merge
6. `feat/rider-locations`
7. `feat/dispatch`: worker, offers, race tests (G1)
8. `feat/live-tracking`: SSE, ETA
9. `feat/simulator`: load script (G2)
10. `feat/ai-support`
11. `feat/bonus-dispatch`: rate limiting, batching, surge
12. `feat/live-demo`: map page, invariant check, walkthrough docs

## Deployment

- Create a VPS with 2 vCPU and 4 GB RAM, in an Indian region if possible (DigitalOcean has Bangalore).
- GitHub Actions tests, builds and pushes the image to GHCR, then deploys over SSH and checks health.
- Compose runs Caddy, `api`, `worker`, Postgres and Redis. Only Caddy is exposed publicly.
- Point `tomato.xrudra.dev` at the VPS as a **DNS-only** Cloudflare record. Caddy provides HTTPS, and Cloudflare bot checks cannot block the automated tests.
- Set `EVAL_MODE=true` and the webhook secret from the brief. Eval actors never include admins, and the endpoint is rate limited.

## What makes it stand out

- **All three bonuses, live.** Batching only applies to the same restaurant with nearby drop-offs, so normal orders still go to the nearest rider. Rate limits are per user and sized above the evaluator's load.
- **Live proof of correctness:** a public, read-only endpoint that counts double assignments and over-capacity riders directly from the database.
- **Live map** at the root URL, showing riders, orders and ETAs during a simulation.
- **`docs/WALKTHROUGH.md`** answering the three walkthrough questions, with links to the code and tests.

## Unclear points in the brief

Ask the organisers about these if you can. Otherwise I will use these defaults and document them in OpenAPI:

- **Order body is not specified.** Default: `restaurant_id`, `items` and an optional drop location. Prices come from the menu; inline item prices are accepted only in eval mode.
- **Initial rider location is not specified.** Default: eval riders start online near the `near` point, then go offline after 60 seconds without a ping.
- **Support request body is not specified.** Default: `question` and an optional `order_id`, falling back to the customer's latest order.

## What I need from you

- **At the start:** approve the Homebrew installs (Node, pnpm, GitHub CLI, OrbStack for Docker) and complete `gh auth login`.
- **Before branch 5:** the VPS IP with SSH access, and the DNS record.
- **Before branch 10:** an LLM API key, added to `.env` and the server, never to the repo.

## Done when

- Race tests pass repeatedly: parallel dispatch, parallel accepts, accept versus expiry, and accept versus cancel.
- The simulator runs 100 riders and 300 orders in 2 minutes **against the live URL**, with zero double assignments and zero capacity violations.
- Forged, stale and repeated webhooks have no effect on orders.
- A fresh clone starts with one documented command.
