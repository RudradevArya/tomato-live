# Try it yourself

The app should be running at http://localhost:3000. Use `/docs` or Postman.

After any login or eval response, copy the `id` and `token`. In `/docs`, click **Authorize** and paste the token before a protected route.

Protected calls need this header:

```text
Authorization: Bearer PASTE_TOKEN
```

## 1a. Health and docs

1. Open http://localhost:3000/docs
2. Expand `GET /health`, click **Try it out**, then **Execute**. Both databases should say `up`.
3. Call `GET /nope`. You should get:

```json
{"error":{"code":"NOT_FOUND","message":"Not found"}}
```

## 1b. Login and roles

1. Call `POST /api/eval/actors` with:

```json
{"riders":1,"restaurants":1,"customers":1,"near":{"lat":12.97,"lng":77.59},"rider_capacity":2}
```

2. Copy the customer token, rider id, and rider token.
3. Authorize as the **customer**. Call `GET /api/riders/{rider id}/offers`. You should get `FORBIDDEN`.
4. Authorize as the **rider**. Call the same route. You should get `{"offers":[]}`.
5. In Beekeeper, open the `users` table. You should see the new rows.

## 1c. Orders

1. Create actors again, this time with 1 restaurant and 1 customer.
2. Authorize as the **customer**. Call `POST /api/orders` with header `Idempotency-Key: try-1c` and:

```json
{"restaurant_id":"<restaurant id>","items":[{"name":"Dosa","quantity":2,"price":80}]}
```

3. Copy the order `id`. Status should be `PLACED` and total `160`.
4. Send the same request again. You should get the same order id.
5. Authorize as the **restaurant**. `{"status":"READY"}` should fail. `{"status":"ACCEPTED"}` should fail until the order is paid.

## 1d. Payment

1. Place an order as in 1c. Copy the order id.
2. As the restaurant, send `{"status":"ACCEPTED"}`. You should get `PAYMENT_REQUIRED`.
3. In the project folder, run this after putting in the order id:

```sh
node --input-type=module -e '
import { createHmac } from "node:crypto";
const raw = JSON.stringify({ id: "evt_try_1d", type: "payment.succeeded", data: { order_id: "PASTE_ORDER_ID", amount: 160 } });
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac("sha256", "whsec_aiopen_r2_test").update(t + "." + raw).digest("hex");
console.log(raw);
console.log("t=" + t + ",v1=" + v1);
'
```

Use the webhook secret from your `.env`. The command above matches the local test secret.

4. In Postman, `POST http://localhost:3000/api/payments/webhook` with that body and header `X-Signature`.
5. Accept the order again. It should become `ACCEPTED`.
6. In Beekeeper, `orders.paid` should be true, and `payment_events` should have one row.

## 2a. Rider location

1. Create 1 rider and 1 customer with `POST /api/eval/actors`.
2. Authorize as the **rider**. Call `POST /api/riders/{rider id}/location` with:

```json
{"lat":12.9716,"lng":77.5946}
```

3. In Redis Insight, connect to `127.0.0.1:6379` and open `riders:locations` and `riders:seen`.
4. Authorize as the **customer** and call the same location route. You should get `FORBIDDEN`.

## 2b. Offer and accept

1. Create 2 riders, 1 restaurant, and 1 customer.
2. Ping rider 1 at `{"lat":12.97,"lng":77.59}`.
3. Ping rider 2 at `{"lat":13.08,"lng":77.59}`.
4. As the customer, place an order with `Idempotency-Key: try-2b` and a drop location:

```json
{"restaurant_id":"<restaurant id>","items":[{"name":"Dosa","quantity":2,"price":80}],"drop":{"lat":12.98,"lng":77.60}}
```

5. Pay with the webhook command from 1d. Use a new event id, such as `evt_try_2b`.
6. As the restaurant, set `ACCEPTED`, then `READY`.
7. As rider 1, call `GET /api/riders/{rider 1 id}/offers`. You should see the order. Copy `offer_id`.
8. As rider 2, the offers list should be empty.
9. As rider 1, call `POST /api/riders/{rider 1 id}/offers/{offer id}/accept`.
10. `GET /api/orders/{order id}` should show rider 1 and status `READY`.

## 2c. Ignored offer

Repeat 2b with key `try-2c`, but do not accept.

1. In Beekeeper, set that offer's `expires_at` to a time in the past.
2. Wait about 3 seconds and refresh `offers`.
3. The old offer should be `EXPIRED`. Rider 2 should have a new `PENDING` offer.
4. Rider 1 accepting the old offer should get `OFFER_EXPIRED`.
5. Rider 2 can accept the new offer.

## 3a. Live tracking

1. Finish 2b so a rider is assigned. Keep the customer token and order id.
2. In a terminal:

```sh
curl -N -H "Authorization: Bearer CUSTOMER_TOKEN" \
  http://localhost:3000/api/orders/ORDER_ID/track
```

3. You should see a `snapshot` event with status, location, and `eta_minutes`.
4. Ping the rider to a new point. The same terminal should print an `update` event.
5. Another customer's token on the same URL should get `FORBIDDEN`.

## 3b. AI support

1. Place an order as the customer. Copy the order id.
2. Authorize as that customer. Call `POST /api/support/ask` with:

```json
{"question":"Where is my order?","order_id":"<order id>"}
```

3. `status` should match `GET /api/orders/{order id}`. For a new unpaid order, `delay_reason` should be `PAYMENT_PENDING`.
4. Ask about a made-up order id such as `11111111-1111-4111-8111-111111111111`. The answer should say it does not have that order, and `status` should be `null`.
5. Another customer asking about the first customer's order should get `NOT_FOUND`.

If `LLM_API_KEY` is empty, the answer comes from the order data only. To use a model, put `LLM_API_KEY` in `.env`, keep `LLM_BASE_URL=https://api.openai.com/v1` and `LLM_MODEL=gpt-4o-mini`, then run `docker compose up -d --force-recreate app`. Ask the same question again. The model calls `get_order` first. The `answer` field should still match the live `status` and ETA.

## Bonus

1. Rate limiting: call any protected route more than 600 times in a minute. You should get `RATE_LIMITED`. `POST /api/eval/actors` is not limited.
2. Batching: create 1 rider with capacity 2. Place and ready two orders from the same restaurant with drops close together. The rider should see two offers. Accept one. Both orders should get that rider.
3. Surge: create more ready orders than nearby riders. Dispatch then prefers a rider with more spare room, even if that rider is a bit farther away.

## G2. Load simulator

1. Keep the app running with `EVAL_MODE=true`.
2. In the project folder: `pnpm simulate`
3. The JSON at the end should show `delivered` equal to `orders`, `double_assignments` 0, and `capacity_overflows` 0.
4. For a short run: `SIM_RIDERS=8 SIM_ORDERS=16 SIM_SECONDS=30 pnpm simulate`

## Deploy

1. Follow [docs/DEPLOY.md](DEPLOY.md).
2. Open `https://tomato.xrudra.dev/health`. Both databases should say `up`.
3. Open `https://tomato.xrudra.dev/docs` and place one paid order through to `READY`.
4. Against the live URL: `SIM_BASE=https://tomato.xrudra.dev SIM_RIDERS=8 SIM_ORDERS=16 SIM_SECONDS=30 pnpm simulate`
