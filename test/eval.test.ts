import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildTestApp } from "./helpers.ts";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildTestApp();
});
afterAll(() => app.close());

const body = {
  riders: 2,
  restaurants: 1,
  customers: 1,
  near: { lat: 12.97, lng: 77.59 },
  rider_capacity: 2,
};

test("creates the requested actors with working tokens", async () => {
  const created = await app.inject({ method: "POST", url: "/api/eval/actors", payload: body });
  const actors = created.json();

  expect(created.statusCode).toBe(200);
  expect(actors.riders).toHaveLength(2);
  expect(actors.restaurants).toHaveLength(1);
  expect(actors.customers).toHaveLength(1);
  expect(actors.riders[0]).toMatchObject({ capacity: 2 });

  const me = await app.inject({
    method: "GET",
    url: "/api/me",
    headers: { authorization: `Bearer ${actors.riders[0].token}` },
  });
  expect(me.json()).toEqual({ id: actors.riders[0].id, role: "rider" });
});

test("rider capacity defaults to 2 when it is omitted", async () => {
  const created = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: { riders: 1, restaurants: 0, customers: 0, near: { lat: 12.97, lng: 77.59 } },
  });

  expect(created.statusCode).toBe(200);
  expect(created.json().riders[0].capacity).toBe(2);
});

test("the test actors route is hidden when eval mode is off", async () => {
  const closed = await buildTestApp({ EVAL_MODE: false });
  const response = await closed.inject({ method: "POST", url: "/api/eval/actors", payload: body });
  await closed.close();

  expect(response.statusCode).toBe(404);
  expect(response.json().error.code).toBe("NOT_FOUND");
});
