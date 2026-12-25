import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { signWebhook } from "../src/modules/payments/payments.signature.ts";
import { buildTestApp, testConfig } from "./helpers.ts";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildTestApp();
});
afterAll(() => app.close());

async function actors() {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {
      riders: 1,
      restaurants: 2,
      customers: 2,
      near: { lat: 12.97, lng: 77.59 },
      rider_capacity: 2,
    },
  });
  return response.json() as {
    riders: { id: string; token: string }[];
    restaurants: { id: string; token: string }[];
    customers: { id: string; token: string }[];
  };
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

const items = [{ name: "Dosa", quantity: 2, price: 80 }];

async function place(token: string, restaurantId: string, key: string, bodyItems = items) {
  return app.inject({
    method: "POST",
    url: "/api/orders",
    headers: { ...auth(token), "idempotency-key": key },
    payload: { restaurant_id: restaurantId, items: bodyItems },
  });
}

async function setStatus(token: string, orderId: string, status: string) {
  return app.inject({
    method: "POST",
    url: `/api/orders/${orderId}/status`,
    headers: auth(token),
    payload: { status },
  });
}

async function pay(orderId: string, amount: number) {
  const raw = JSON.stringify({
    id: `evt_${orderId}`,
    type: "payment.succeeded",
    data: { order_id: orderId, amount },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  return app.inject({
    method: "POST",
    url: "/api/payments/webhook",
    headers: {
      "content-type": "application/json",
      "x-signature": signWebhook(testConfig.WEBHOOK_SECRET, timestamp, raw),
    },
    payload: raw,
  });
}

test("the same key returns the same order, even at the same moment", async () => {
  const people = await actors();
  const customer = people.customers[0]!;
  const restaurant = people.restaurants[0]!;
  const [first, second] = await Promise.all([
    place(customer.token, restaurant.id, "same-key"),
    place(customer.token, restaurant.id, "same-key"),
  ]);

  expect([first.statusCode, second.statusCode].sort()).toEqual([200, 201]);
  expect(first.json().id).toBe(second.json().id);
  expect(first.json()).toMatchObject({ status: "PLACED", total: 160 });
});

test("the same key with a different body is rejected", async () => {
  const people = await actors();
  const customer = people.customers[0]!;
  const restaurant = people.restaurants[0]!;
  await place(customer.token, restaurant.id, "changed-key");
  const again = await place(customer.token, restaurant.id, "changed-key", [
    { name: "Idli", quantity: 1, price: 40 },
  ]);

  expect(again.statusCode).toBe(409);
  expect(again.json().error.code).toBe("IDEMPOTENCY_CONFLICT");
});

test("another customer cannot read the order", async () => {
  const people = await actors();
  const customer = people.customers[0]!;
  const other = people.customers[1]!;
  const restaurant = people.restaurants[0]!;
  const created = await place(customer.token, restaurant.id, "owner-key");

  const stolen = await app.inject({
    method: "GET",
    url: `/api/orders/${created.json().id}`,
    headers: auth(other.token),
  });
  expect(stolen.statusCode).toBe(403);
});

test("a restaurant cannot skip from placed to ready", async () => {
  const people = await actors();
  const customer = people.customers[0]!;
  const restaurant = people.restaurants[0]!;
  const created = await place(customer.token, restaurant.id, "skip-key");

  const skipped = await setStatus(restaurant.token, created.json().id, "READY");
  expect(skipped.statusCode).toBe(409);
  expect(skipped.json().error.code).toBe("ILLEGAL_TRANSITION");
});

test("the restaurant can accept and ready an order, and the customer can cancel before pickup", async () => {
  const people = await actors();
  const customer = people.customers[0]!;
  const restaurant = people.restaurants[0]!;
  const created = await place(customer.token, restaurant.id, "flow-key");
  const orderId = created.json().id;
  await pay(orderId, created.json().total);

  expect((await setStatus(restaurant.token, orderId, "ACCEPTED")).json().status).toBe("ACCEPTED");
  expect((await setStatus(restaurant.token, orderId, "READY")).json().status).toBe("READY");
  expect((await setStatus(customer.token, orderId, "CANCELLED")).json().status).toBe("CANCELLED");
});

test("a customer cannot mark an order ready, and another restaurant cannot touch it", async () => {
  const people = await actors();
  const customer = people.customers[0]!;
  const restaurant = people.restaurants[0]!;
  const otherRestaurant = people.restaurants[1]!;
  const created = await place(customer.token, restaurant.id, "roles-key");
  const orderId = created.json().id;
  await pay(orderId, created.json().total);
  await setStatus(restaurant.token, orderId, "ACCEPTED");

  expect((await setStatus(customer.token, orderId, "READY")).statusCode).toBe(403);
  expect((await setStatus(otherRestaurant.token, orderId, "READY")).statusCode).toBe(403);
});

test("a restaurant cannot accept an unpaid order", async () => {
  const people = await actors();
  const customer = people.customers[0]!;
  const restaurant = people.restaurants[0]!;
  const created = await place(customer.token, restaurant.id, "unpaid-key");

  const accepted = await setStatus(restaurant.token, created.json().id, "ACCEPTED");
  expect(accepted.statusCode).toBe(409);
  expect(accepted.json().error.code).toBe("PAYMENT_REQUIRED");
});

test("five parallel requests with the same key create one order", async () => {
  const people = await actors();
  const customer = people.customers[0]!;
  const restaurant = people.restaurants[0]!;
  const responses = await Promise.all(
    Array.from({ length: 5 }, () => place(customer.token, restaurant.id, "parallel-key")),
  );
  const ids = new Set(responses.map((response) => response.json().id));

  expect(ids.size).toBe(1);
  expect(responses.every((response) => response.statusCode === 200 || response.statusCode === 201)).toBe(true);
});

test("a missing idempotency key is rejected", async () => {
  const people = await actors();
  const response = await app.inject({
    method: "POST",
    url: "/api/orders",
    headers: auth(people.customers[0]!.token),
    payload: { restaurant_id: people.restaurants[0]!.id, items },
  });

  expect(response.statusCode).toBe(400);
});

test("pickup is rejected until a rider is assigned", async () => {
  const people = await actors();
  const customer = people.customers[0]!;
  const restaurant = people.restaurants[0]!;
  const rider = people.riders[0]!;
  const created = await place(customer.token, restaurant.id, "pickup-key");
  const orderId = created.json().id;
  await pay(orderId, created.json().total);
  await setStatus(restaurant.token, orderId, "ACCEPTED");
  await setStatus(restaurant.token, orderId, "READY");

  expect((await setStatus(rider.token, orderId, "PICKED_UP")).statusCode).toBe(403);
});
