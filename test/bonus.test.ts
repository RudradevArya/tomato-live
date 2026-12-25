import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { signWebhook } from "../src/modules/payments/payments.signature.ts";
import { buildTestApp, testConfig } from "./helpers.ts";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildTestApp();
});
afterAll(() => app.close());

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function paidOrder(
  customerToken: string,
  restaurant: { id: string; token: string },
  key: string,
  drop: { lat: number; lng: number },
) {
  const created = await app.inject({
    method: "POST",
    url: "/api/orders",
    headers: { ...auth(customerToken), "idempotency-key": key },
    payload: {
      restaurant_id: restaurant.id,
      items: [{ name: "Dosa", quantity: 1, price: 80 }],
      drop,
    },
  });
  const order = created.json() as { id: string; total: number };
  const raw = JSON.stringify({
    id: `evt_${order.id}`,
    type: "payment.succeeded",
    data: { order_id: order.id, amount: order.total },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  await app.inject({
    method: "POST",
    url: "/api/payments/webhook",
    headers: {
      "content-type": "application/json",
      "x-signature": signWebhook(testConfig.WEBHOOK_SECRET, timestamp, raw),
    },
    payload: raw,
  });
  await app.inject({
    method: "POST",
    url: `/api/orders/${order.id}/status`,
    headers: auth(restaurant.token),
    payload: { status: "ACCEPTED" },
  });
  return order;
}

test("too many requests from one user are blocked", async () => {
  const limited = await buildTestApp({ RATE_LIMIT_PER_MINUTE: 2 });
  const first = await limited.inject({ method: "GET", url: "/api/me" });
  const second = await limited.inject({ method: "GET", url: "/api/me" });
  const third = await limited.inject({ method: "GET", url: "/api/me" });
  await limited.close();

  expect(first.statusCode).toBe(401);
  expect(second.statusCode).toBe(401);
  expect(third.statusCode).toBe(429);
  expect(third.json().error.code).toBe("RATE_LIMITED");
});

test("the eval actors route is not rate limited", async () => {
  const limited = await buildTestApp({ RATE_LIMIT_PER_MINUTE: 1 });
  const response = await limited.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: { riders: 0, restaurants: 0, customers: 0, near: { lat: 1, lng: 1 } },
  });
  const again = await limited.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: { riders: 0, restaurants: 0, customers: 0, near: { lat: 1, lng: 1 } },
  });
  await limited.close();

  expect(response.statusCode).toBe(200);
  expect(again.statusCode).toBe(200);
});

test("two nearby orders from one restaurant are offered together", async () => {
  const created = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {
      riders: 1,
      restaurants: 1,
      customers: 1,
      near: { lat: 31.2, lng: 77.59 },
      rider_capacity: 2,
    },
  });
  const people = created.json();
  const restaurant = people.restaurants[0];
  const rider = people.riders[0];
  const customer = people.customers[0];

  const first = await paidOrder(customer.token, restaurant, "batch-1", { lat: 31.201, lng: 77.591 });
  const second = await paidOrder(customer.token, restaurant, "batch-2", { lat: 31.202, lng: 77.592 });
  // Mark both ready before waiting, so dispatch can see the pair.
  for (const order of [first, second]) {
    await app.inject({
      method: "POST",
      url: `/api/orders/${order.id}/status`,
      headers: auth(restaurant.token),
      payload: { status: "READY" },
    });
  }

  let offers: { offer_id: string; order_id: string }[] = [];
  for (let attempt = 0; attempt < 40 && offers.length < 2; attempt += 1) {
    const response = await app.inject({
      method: "GET",
      url: `/api/riders/${rider.id}/offers`,
      headers: auth(rider.token),
    });
    offers = response.json().offers;
    if (offers.length < 2) await new Promise((resolve) => setTimeout(resolve, 100));
  }

  expect(offers).toHaveLength(2);
  const accepted = await app.inject({
    method: "POST",
    url: `/api/riders/${rider.id}/offers/${offers[0]!.offer_id}/accept`,
    headers: auth(rider.token),
  });
  expect(accepted.statusCode).toBe(200);

  for (const offer of offers) {
    const order = await app.inject({
      method: "GET",
      url: `/api/orders/${offer.order_id}`,
      headers: auth(customer.token),
    });
    expect(order.json().rider_id).toBe(rider.id);
  }
});
