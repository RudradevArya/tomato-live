import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { signWebhook } from "../src/modules/payments/payments.signature.ts";
import { buildTestApp, testConfig } from "./helpers.ts";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildTestApp();
});
afterAll(() => app.close());

async function actors(riderCount = 2) {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {
      riders: riderCount,
      restaurants: 1,
      customers: 1,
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

async function readyOrder(people: Awaited<ReturnType<typeof actors>>, key: string) {
  const created = await app.inject({
    method: "POST",
    url: "/api/orders",
    headers: { ...auth(people.customers[0]!.token), "idempotency-key": key },
    payload: {
      restaurant_id: people.restaurants[0]!.id,
      items: [{ name: "Dosa", quantity: 2, price: 80 }],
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
  for (const status of ["ACCEPTED", "READY"] as const) {
    await app.inject({
      method: "POST",
      url: `/api/orders/${order.id}/status`,
      headers: auth(people.restaurants[0]!.token),
      payload: { status },
    });
  }
  return order;
}

async function waitForOffer(rider: { id: string; token: string }) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const response = await app.inject({
      method: "GET",
      url: `/api/riders/${rider.id}/offers`,
      headers: auth(rider.token),
    });
    const offers = response.json().offers as { offer_id: string; order_id: string }[];
    if (offers[0]) return offers[0];
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("No offer arrived");
}

test("a ready order is offered to the nearest rider", async () => {
  const people = await actors();
  const near = people.riders[0]!;
  const far = people.riders[1]!;
  await app.inject({
    method: "POST",
    url: `/api/riders/${near.id}/location`,
    headers: auth(near.token),
    payload: { lat: 12.97, lng: 77.59 },
  });
  await app.inject({
    method: "POST",
    url: `/api/riders/${far.id}/location`,
    headers: auth(far.token),
    payload: { lat: 13.08, lng: 77.59 },
  });

  const order = await readyOrder(people, "dispatch-near");
  const offer = await waitForOffer(near);
  expect(offer.order_id).toBe(order.id);

  const farOffers = await app.inject({
    method: "GET",
    url: `/api/riders/${far.id}/offers`,
    headers: auth(far.token),
  });
  expect(farOffers.json().offers).toEqual([]);
});

test("accepting an offer assigns that rider to the order", async () => {
  const people = await actors(1);
  const rider = people.riders[0]!;
  const order = await readyOrder(people, "dispatch-accept");
  const offer = await waitForOffer(rider);

  const accepted = await app.inject({
    method: "POST",
    url: `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
    headers: auth(rider.token),
  });
  expect(accepted.statusCode).toBe(200);
  expect(accepted.json()).toMatchObject({ order_id: order.id, rider_id: rider.id, status: "READY" });

  const fetched = await app.inject({
    method: "GET",
    url: `/api/orders/${order.id}`,
    headers: auth(people.customers[0]!.token),
  });
  expect(fetched.json().rider_id).toBe(rider.id);
});

test("another rider cannot accept someone else's offer", async () => {
  const people = await actors();
  await readyOrder(people, "dispatch-owner");

  let owner = people.riders[0]!;
  let offer: { offer_id: string; order_id: string } | undefined;
  for (let attempt = 0; attempt < 40 && !offer; attempt += 1) {
    for (const rider of people.riders) {
      const response = await app.inject({
        method: "GET",
        url: `/api/riders/${rider.id}/offers`,
        headers: auth(rider.token),
      });
      const found = response.json().offers[0] as { offer_id: string; order_id: string } | undefined;
      if (found) {
        owner = rider;
        offer = found;
        break;
      }
    }
    if (!offer) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!offer) throw new Error("No offer arrived");
  const other = people.riders.find((rider) => rider.id !== owner.id)!;

  const stolen = await app.inject({
    method: "POST",
    url: `/api/riders/${other.id}/offers/${offer.offer_id}/accept`,
    headers: auth(other.token),
  });
  expect(stolen.statusCode).toBe(404);
});
