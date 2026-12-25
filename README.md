# Tomato Live

Backend for food delivery: orders, rider dispatch and live tracking.

## Run it

You need Docker.

```sh
cp .env.example .env
docker compose up -d --build --wait
```

Put your own `JWT_SECRET` and `WEBHOOK_SECRET` in `.env`. They are not stored in the repo.

- API docs: http://localhost:3000/docs
- Health check: http://localhost:3000/health

In `/docs`, click **Authorize** and paste a token to call protected routes.

Create test users with `POST /api/eval/actors`. That route is on only when `EVAL_MODE=true`.

Place an order with `POST /api/orders` and an `Idempotency-Key` header. The restaurant can accept it only after `POST /api/payments/webhook` marks it paid.

Riders send `POST /api/riders/:id/location` with `{ "lat", "lng" }`. A rider with no ping for 60 seconds is treated as offline.

When an order becomes `READY`, a background job offers it to the nearest free rider. The rider reads `GET /api/riders/:id/offers` and accepts with `POST /api/riders/:id/offers/:offerId/accept`. If the rider does not accept within 30 seconds, the offer moves to the next rider.

The customer watches `GET /api/orders/:id/track`. It streams the status, rider location, and ETA.

The customer can ask `POST /api/support/ask` with `{ "question", "order_id" }`. The answer uses live order data. Set `LLM_API_KEY` in `.env` to use any OpenAI-compatible model. The model must call `get_order` before it answers. Leave the key empty to answer from the database only. After changing `.env`, recreate the app with `docker compose up -d --force-recreate app`.

Bonus features:
- Rate limiting is on for every route except `/health`, `/docs`, `/api/eval/actors`, and the payment webhook. The default is 600 requests a minute per user.
- Batching: two `READY` orders from the same restaurant, with drop points within 1.5 km, can be offered to one rider with room for both. Accepting one offer assigns both orders.
- Surge: when ready orders outnumber nearby riders, dispatch searches farther and prefers the rider with more spare room.

Step-by-step checks for each stage are in [docs/TRY.md](docs/TRY.md). The system map is in [ARCHITECTURE.md](ARCHITECTURE.md).

Stop it with `docker compose down`.

## Deploy

On a VPS, use the production Compose file. Caddy serves HTTPS. Postgres and Redis stay off the public ports.

```sh
docker compose -f compose.prod.yaml up -d --build --wait
```

The full steps are in [docs/DEPLOY.md](docs/DEPLOY.md).

## Work on it

You need Node 26 and pnpm.

```sh
cp .env.example .env
pnpm install
docker compose up -d --wait postgres redis
pnpm dev
```

`pnpm dev` uses port 3000, so stop the packaged app first with `docker compose stop app`.

Run the checks with `pnpm test` and `pnpm typecheck`.

With the app running and `EVAL_MODE=true`, run the load simulator:

```sh
pnpm simulate
```

It creates 100 riders and 200 orders, moves the riders, and checks that no order gets two riders and no rider goes over capacity. Smaller runs: `SIM_RIDERS=8 SIM_ORDERS=16 SIM_SECONDS=30 pnpm simulate`.
