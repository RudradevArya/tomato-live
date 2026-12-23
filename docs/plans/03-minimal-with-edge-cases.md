
# Tomato Live: Minimal Backend

## Goal

Meet M1 to M7 with the least code, plus race tests and one bonus. It is one Node app running the API and the queue worker together, with Postgres and Redis.

**Stack:** TypeScript, Fastify, Zod, Drizzle, BullMQ, Vitest.

```mermaid
flowchart LR
  Client -->|"HTTP and SSE"| App["Node app: API and worker"]
  App -->|"orders, offers, payments"| Postgres
  App -->|"rider locations, job queue"| Redis
```

## Step 1: Order flow (`feat/order-flow`)

- Project setup, Docker Compose for Postgres and Redis, and CI that runs the tests
- Register and login with JWT roles, one error format, `/docs`, and the eval actors endpoint behind `EVAL_MODE`
- One table of allowed transitions, including which role may make each one
- **Ownership checks:** a shared guard rejects acting on someone else's data. Riders act only as themselves, restaurants only on their own orders, and customers see only their own orders. Admins can read everything.
- **Cancellation:** allowed in `PLACED`, `ACCEPTED` and `READY`, and rejected from `PICKED_UP` onwards. The customer, the restaurant or an admin can cancel.
- Unique `(customer_id, idempotency_key)`, so a retry returns the same order
- Webhook: check the signature on the raw body, the timestamp (5 minutes) and the amount, and store each event ID once
- The restaurant can accept only after payment

**Test:** illegal transitions, late cancellations, access to another user's order, duplicate orders, and forged or replayed webhooks all fail safely.

## Step 2: Dispatch (`feat/dispatch`)

- Each ping overwrites the rider's position and last-seen time in Redis. Riders silent for 60 seconds are skipped.
- `READY` queues one job per order. The job expires the old offer, offers the next nearest rider, and runs again after 30 seconds. If nobody is free, it retries sooner.
- **Repeat offers:** riders already offered this order are skipped. Once every nearby rider has been tried, the list starts over.
- **Cancelling a `READY` order:** cancel takes the same order lock as accept, so only one can win. It withdraws the pending offer, and the order stops counting towards the rider's capacity.
- **One rider per order:** offering and accepting both lock the order row, and a unique index allows one pending offer per order.
- **Never over capacity:** both then lock the rider row and count active orders plus pending offers.
- **Late accept:** Postgres checks the expiry time and the API returns `409 OFFER_EXPIRED`.
- On startup, `READY` orders without a rider are queued again, so a crash loses nothing.

**Test:** parallel accepts, accept versus expiry, accept versus cancel, no immediate repeat offer, and 300 orders across 100 riders with zero double assignments.

## Step 3: Customer side (`feat/tracking-and-support`)

- SSE sends the current state on connect, then status, location and ETA updates
- ETA is distance divided by average speed, plus preparation time before pickup
- **AI support:** one `get_order` tool, limited to the customer's own orders. It returns status, payment status, timestamps, offer history and ETA, or says the order was not found. The response's `status` field always comes from the database.
- If the AI provider fails, a template answers from the same data
- **Delay reasons:** simple rules on order timestamps pick one of `PAYMENT_PENDING`, `RESTAURANT_PREP_DELAY`, `NO_RIDER_AVAILABLE`, `DELIVERY_IN_TRANSIT_DELAY` or `ON_TIME`. Admins can see it for each order.

**Test:** a rider ping reaches the subscriber, support never reports a wrong status or invents a missing order, and each delay reason has a unit test.

## Step 4: Ship (`feat/ship`)

- Rate limiting per user, set above the evaluator's traffic. This is the one bonus.
- One Docker image, deployed by hand with Docker Compose to a small VPS, with Caddy for HTTPS
- `tomato.xrudra.dev` as a DNS-only Cloudflare record, so bot checks cannot block the tests
- README with setup, API examples and answers to the three walkthrough questions

**Test:** run the full order flow and a 100-rider, 300-order load against the live URL.

## Code style

- One folder per feature in `src/modules/`, with shared code in `src/shared/`
- Business rules (transitions, ETA, signatures, delay reasons) are small pure functions with unit tests
- Small conventional commits, and one PR per step, merged without squashing

## Assumptions where the brief is silent

- **Order body:** `restaurant_id`, `items` as `{name, quantity, price}`, and an optional drop location. The server calculates the total. There is no menu, so item prices are trusted from the client.
- **Eval riders:** they start online near the `near` point, then go offline after 60 seconds without a ping.
- **Support body:** `question` and an optional `order_id`, defaulting to the latest order.

## What I need from you

- **Step 1:** approval to install Node, pnpm, GitHub CLI and OrbStack (for Docker), and your GitHub login
- **Step 3:** an AI provider API key, kept in `.env`
- **Step 4:** a VPS with SSH access, and the DNS record

## To add to this plan later

- Simulator script (G2), needed before the live load test in step 4
- Exact ETA formula: road factor, speed, and the legs before and after pickup
- Architecture rules (pure rules files, thin routes) and the shared-code list (roles, errors, limits)

## Later, only if there is time

Batching, surge-aware assignment, a live map and automated deployment.
