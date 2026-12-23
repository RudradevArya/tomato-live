# Tomato Live

Backend for food delivery: orders, rider dispatch and live tracking.

## Run it

You need Docker.

```sh
docker compose up -d --build --wait
```

- API docs: http://localhost:3000/docs
- Health check: http://localhost:3000/health

In `/docs`, click **Authorize** and paste a token to call protected routes.

Create test users with `POST /api/eval/actors`. That route is on only when `EVAL_MODE=true`.

Stop it with `docker compose down`.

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
