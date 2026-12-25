# Deploy

This puts Tomato Live on a VPS at `https://tomato.xrudra.dev`.

You need Docker, ports 80 and 443 open, and a DNS record for the domain.

## 1. Point the domain

In Cloudflare, add an **A** record:

- Name: `tomato`
- Target: the VPS IP
- Proxy: **DNS only** (grey cloud)

DNS only lets Caddy get a certificate and keeps Server-Sent Events from being buffered.

## 2. Copy the app

```sh
git clone https://github.com/RudradevArya/tomato-live.git
cd tomato-live
cp .env.example .env
```

Edit `.env`:

- `JWT_SECRET`: at least 32 characters
- `WEBHOOK_SECRET`: a long random string
- `POSTGRES_PASSWORD`: a long password with letters and numbers only
- `DOMAIN=tomato.xrudra.dev`
- `EVAL_MODE=true` while the grader is testing
- `LLM_API_KEY` if you want model answers

`DATABASE_URL` and `REDIS_URL` in `.env` are ignored in production. Compose points the app at the Postgres and Redis containers.

## 3. Start it

```sh
docker compose -f compose.prod.yaml up -d --build --wait
```

Check:

- https://tomato.xrudra.dev/health
- https://tomato.xrudra.dev/docs

Stop it with `docker compose -f compose.prod.yaml down`. Add `-v` only if you also want to delete the database.

## 4. Update it

```sh
git pull
docker compose -f compose.prod.yaml up -d --build --wait
```
