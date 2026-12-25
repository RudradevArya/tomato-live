import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { signWebhook } from "../src/modules/payments/payments.signature.ts";
import { buildTestApp, testConfig } from "./helpers.ts";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildTestApp();
});
afterAll(() => app.close());

async function placeOrder() {
  const actors = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {
      riders: 0,
      restaurants: 1,
      customers: 1,
      near: { lat: 12.97, lng: 77.59 },
      rider_capacity: 2,
    },
  });
  const people = actors.json();
  const created = await app.inject({
    method: "POST",
    url: "/api/orders",
    headers: {
      authorization: `Bearer ${people.customers[0].token}`,
      "idempotency-key": `pay-${crypto.randomUUID()}`,
    },
    payload: {
      restaurant_id: people.restaurants[0].id,
      items: [{ name: "Dosa", quantity: 2, price: 80 }],
    },
  });
  return {
    order: created.json() as { id: string; total: number },
    customerToken: people.customers[0].token as string,
  };
}

function webhook(body: object, options: { secret?: string; timestamp?: number; signature?: string } = {}) {
  const raw = JSON.stringify(body);
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const signature = options.signature ?? signWebhook(options.secret ?? testConfig.WEBHOOK_SECRET, timestamp, raw);
  return app.inject({
    method: "POST",
    url: "/api/payments/webhook",
    headers: { "content-type": "application/json", "x-signature": signature },
    payload: raw,
  });
}

test("a signed payment marks the order paid", async () => {
  const { order, customerToken } = await placeOrder();
  const response = await webhook({
    id: `evt_${order.id}`,
    type: "payment.succeeded",
    data: { order_id: order.id, amount: order.total },
  });

  expect(response.statusCode).toBe(200);
  const fetched = await app.inject({
    method: "GET",
    url: `/api/orders/${order.id}`,
    headers: { authorization: `Bearer ${customerToken}` },
  });
  expect(fetched.json().paid).toBe(true);
});

test("a forged signature does not mark the order paid", async () => {
  const { order, customerToken } = await placeOrder();
  const response = await webhook(
    {
      id: `evt_forged_${order.id}`,
      type: "payment.succeeded",
      data: { order_id: order.id, amount: order.total },
    },
    { secret: "wrong-secret" },
  );

  expect(response.statusCode).toBe(401);
  expect(response.json().error.code).toBe("INVALID_SIGNATURE");
  const fetched = await app.inject({
    method: "GET",
    url: `/api/orders/${order.id}`,
    headers: { authorization: `Bearer ${customerToken}` },
  });
  expect(fetched.json().paid).toBe(false);
});

test("replaying the same payment event is a safe no-op", async () => {
  const { order } = await placeOrder();
  const body = {
    id: `evt_replay_${order.id}`,
    type: "payment.succeeded",
    data: { order_id: order.id, amount: order.total },
  };

  expect((await webhook(body)).statusCode).toBe(200);
  expect((await webhook(body)).statusCode).toBe(200);
});

test("a stale signature is rejected", async () => {
  const { order } = await placeOrder();
  const response = await webhook(
    {
      id: `evt_stale_${order.id}`,
      type: "payment.succeeded",
      data: { order_id: order.id, amount: order.total },
    },
    { timestamp: Math.floor(Date.now() / 1000) - 301 },
  );

  expect(response.statusCode).toBe(401);
});

test("a wrong amount does not mark the order paid", async () => {
  const { order, customerToken } = await placeOrder();
  const response = await webhook({
    id: `evt_amount_${order.id}`,
    type: "payment.succeeded",
    data: { order_id: order.id, amount: 1 },
  });

  expect(response.statusCode).toBe(409);
  expect(response.json().error.code).toBe("AMOUNT_MISMATCH");
  const fetched = await app.inject({
    method: "GET",
    url: `/api/orders/${order.id}`,
    headers: { authorization: `Bearer ${customerToken}` },
  });
  expect(fetched.json().paid).toBe(false);
});
