import type { FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, test } from "vitest";
import { findNearbyRiders, saveRiderLocation } from "../src/modules/riders/locations.ts";
import { buildTestApp, testConfig } from "./helpers.ts";

let app: FastifyInstance;
let redis: Redis;

beforeAll(async () => {
  app = await buildTestApp();
  redis = new Redis(testConfig.REDIS_URL);
});

afterAll(async () => {
  redis.disconnect();
  await app.close();
});

async function actors() {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {
      riders: 2,
      restaurants: 0,
      customers: 1,
      near: { lat: 12.97, lng: 77.59 },
      rider_capacity: 2,
    },
  });
  return response.json() as {
    riders: { id: string; token: string }[];
    customers: { id: string; token: string }[];
  };
}

test("a rider ping stores the latest location", async () => {
  const people = await actors();
  const rider = people.riders[0]!;
  const response = await app.inject({
    method: "POST",
    url: `/api/riders/${rider.id}/location`,
    headers: { authorization: `Bearer ${rider.token}` },
    payload: { lat: 12.971, lng: 77.594 },
  });

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ id: rider.id, lat: 12.971, lng: 77.594 });
});

test("a customer cannot ping a rider location", async () => {
  const people = await actors();
  const rider = people.riders[0]!;
  const customer = people.customers[0]!;
  const response = await app.inject({
    method: "POST",
    url: `/api/riders/${rider.id}/location`,
    headers: { authorization: `Bearer ${customer.token}` },
    payload: { lat: 12.97, lng: 77.59 },
  });

  expect(response.statusCode).toBe(403);
});

test("a rider cannot ping another rider's location", async () => {
  const people = await actors();
  const rider = people.riders[0]!;
  const other = people.riders[1]!;
  const response = await app.inject({
    method: "POST",
    url: `/api/riders/${other.id}/location`,
    headers: { authorization: `Bearer ${rider.token}` },
    payload: { lat: 12.97, lng: 77.59 },
  });

  expect(response.statusCode).toBe(403);
});

test("the nearest online rider is returned first", async () => {
  const near = await actors();
  const far = await actors();
  const closeRider = near.riders[0]!;
  const farRider = far.riders[0]!;

  await saveRiderLocation(redis, closeRider.id, { lat: 12.97, lng: 77.59 });
  await saveRiderLocation(redis, farRider.id, { lat: 13.05, lng: 77.59 });

  const found = await findNearbyRiders(redis, { lat: 12.97, lng: 77.59 }, 20);
  const ids = found.map((rider) => rider.id);
  expect(ids.indexOf(closeRider.id)).toBeGreaterThanOrEqual(0);
  expect(ids.indexOf(closeRider.id)).toBeLessThan(ids.indexOf(farRider.id));
});

test("a rider silent for 60 seconds is left out", async () => {
  const people = await actors();
  const rider = people.riders[0]!;
  await saveRiderLocation(redis, rider.id, { lat: 12.97, lng: 77.59 }, Date.now() - 61_000);

  const found = await findNearbyRiders(redis, { lat: 12.97, lng: 77.59 }, 5);
  expect(found.map((item) => item.id)).not.toContain(rider.id);
});
