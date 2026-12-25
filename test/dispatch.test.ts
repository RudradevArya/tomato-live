import type { FastifyInstance } from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, expect, test } from "vitest";
import { signWebhook } from "../src/modules/payments/payments.signature.ts";
import { buildTestApp, testConfig } from "./helpers.ts";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildTestApp();
});
afterAll(() => app.close());

let place = 0;

async function actors(riderCount = 2) {
  // Each test uses its own spot so riders from earlier tests are out of range.
  place += 1;
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {
      riders: riderCount,
      restaurants: 1,
      customers: 1,
      near: { lat: 12.97 + place, lng: 77.59 },
      rider_capacity: 2,
    },
  });
  return {
    ...(response.json() as {
      riders: { id: string; token: string }[];
      restaurants: { id: string; token: string }[];
      customers: { id: string; token: string }[];
    }),
    near: { lat: 12.97 + place, lng: 77.59 },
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
    payload: people.near,
  });
  await app.inject({
    method: "POST",
    url: `/api/riders/${far.id}/location`,
    headers: auth(far.token),
    payload: { lat: people.near.lat + 0.11, lng: people.near.lng },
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

async function expireOffer(offerId: string) {
  const client = new Client({ connectionString: testConfig.DATABASE_URL });
  await client.connect();
  await client.query("update offers set expires_at = now() - interval '1 second' where id = $1", [offerId]);
  await client.end();
}

async function waitForOfferOnOrder(rider: { id: string; token: string }, orderId: string) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const response = await app.inject({
      method: "GET",
      url: `/api/riders/${rider.id}/offers`,
      headers: auth(rider.token),
    });
    const offer = (response.json().offers as { offer_id: string; order_id: string }[]).find(
      (item) => item.order_id === orderId,
    );
    if (offer) return offer;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("No offer arrived");
}

test("a late accept is rejected even before the worker expires the offer", async () => {
  const people = await actors(1);
  const rider = people.riders[0]!;
  await readyOrder(people, "dispatch-late");
  const offer = await waitForOffer(rider);
  await expireOffer(offer.offer_id);

  const late = await app.inject({
    method: "POST",
    url: `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
    headers: auth(rider.token),
  });
  expect(late.statusCode).toBe(409);
  expect(late.json().error.code).toBe("OFFER_EXPIRED");
});

test("an ignored offer moves to the next rider, not back to the first", async () => {
  const people = await actors();
  const near = people.riders[0]!;
  const far = people.riders[1]!;
  await app.inject({
    method: "POST",
    url: `/api/riders/${near.id}/location`,
    headers: auth(near.token),
    payload: people.near,
  });
  await app.inject({
    method: "POST",
    url: `/api/riders/${far.id}/location`,
    headers: auth(far.token),
    payload: { lat: people.near.lat + 0.11, lng: people.near.lng },
  });

  const order = await readyOrder(people, "dispatch-next");
  const first = await waitForOfferOnOrder(near, order.id);
  await expireOffer(first.offer_id);

  const second = await waitForOfferOnOrder(far, order.id);
  expect(second.order_id).toBe(order.id);

  const nearAgain = await app.inject({
    method: "GET",
    url: `/api/riders/${near.id}/offers`,
    headers: auth(near.token),
  });
  expect(nearAgain.json().offers).toEqual([]);
});

test("two accepts of the same offer cannot both succeed", async () => {
  const people = await actors(1);
  const rider = people.riders[0]!;
  await readyOrder(people, "dispatch-race");
  const offer = await waitForOffer(rider);

  const accept = () =>
    app.inject({
      method: "POST",
      url: `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
      headers: auth(rider.token),
    });
  const results = await Promise.all([accept(), accept()]);
  expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409]);
});

test("cancel and accept cannot both keep the order", async () => {
  const people = await actors(1);
  const rider = people.riders[0]!;
  const order = await readyOrder(people, "dispatch-cancel");
  const offer = await waitForOffer(rider);

  const [accepted, cancelled] = await Promise.all([
    app.inject({
      method: "POST",
      url: `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
      headers: auth(rider.token),
    }),
    app.inject({
      method: "POST",
      url: `/api/orders/${order.id}/status`,
      headers: auth(people.customers[0]!.token),
      payload: { status: "CANCELLED" },
    }),
  ]);

  const fetched = await app.inject({
    method: "GET",
    url: `/api/orders/${order.id}`,
    headers: auth(people.customers[0]!.token),
  });
  expect(["READY", "CANCELLED"]).toContain(fetched.json().status);
  if (fetched.json().status === "CANCELLED") {
    expect(accepted.statusCode === 200 || cancelled.statusCode === 200).toBe(true);
    const offers = await app.inject({
      method: "GET",
      url: `/api/riders/${rider.id}/offers`,
      headers: auth(rider.token),
    });
    expect(offers.json().offers).toEqual([]);
  }
});

test("300 orders across 100 riders never assign one order twice or overfill a rider", async () => {
  const created = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {
      riders: 100,
      restaurants: 1,
      customers: 1,
      near: { lat: 12.97, lng: 77.59 },
      rider_capacity: 2,
    },
  });
  const people = created.json() as {
    riders: { id: string; token: string }[];
    restaurants: { id: string; token: string }[];
    customers: { id: string; token: string }[];
  };

  const orders: { id: string; total: number }[] = [];
  for (let index = 0; index < 300; index += 1) {
    const response = await app.inject({
      method: "POST",
      url: "/api/orders",
      headers: { ...auth(people.customers[0]!.token), "idempotency-key": `load-${index}` },
      payload: {
        restaurant_id: people.restaurants[0]!.id,
        items: [{ name: "Dosa", quantity: 1, price: 80 }],
      },
    });
    orders.push(response.json());
  }

  for (const order of orders) {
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
  }

  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    for (const rider of people.riders) {
      const response = await app.inject({
        method: "GET",
        url: `/api/riders/${rider.id}/offers`,
        headers: auth(rider.token),
      });
      for (const offer of response.json().offers as { offer_id: string }[]) {
        await app.inject({
          method: "POST",
          url: `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
          headers: auth(rider.token),
        });
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  const client = new Client({ connectionString: testConfig.DATABASE_URL });
  await client.connect();
  const doubles = await client.query(`
    select order_id from offers where status = 'ACCEPTED' group by order_id having count(*) > 1
  `);
  const overloaded = await client.query(`
    select rider_id from orders
    where rider_id is not null and status in ('READY', 'PICKED_UP')
    group by rider_id having count(*) > 2
  `);
  const assigned = await client.query(`
    select count(*)::int as count from orders where rider_id is not null and status = 'READY'
  `);
  await client.end();

  expect(doubles.rowCount).toBe(0);
  expect(overloaded.rowCount).toBe(0);
  expect(assigned.rows[0].count).toBeGreaterThan(0);
}, 60_000);
