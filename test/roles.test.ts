import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildTestApp } from "./helpers.ts";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildTestApp();
});
afterAll(() => app.close());

async function register(role: "customer" | "rider", email: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/register",
    payload: { email, password: "correct-horse", role },
  });
  return response.json() as { id: string; token: string };
}

function get(url: string, token?: string) {
  return app.inject({
    method: "GET",
    url,
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

test("a request without a token is rejected", async () => {
  const response = await get("/api/me");

  expect(response.statusCode).toBe(401);
  expect(response.json().error.code).toBe("UNAUTHENTICATED");
});

test("a token shows who it belongs to", async () => {
  const customer = await register("customer", "me@test.dev");
  const response = await get("/api/me", customer.token);

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ id: customer.id, role: "customer" });
});

test("a customer cannot read a rider's offers", async () => {
  const customer = await register("customer", "hungry@test.dev");
  const rider = await register("rider", "bike@test.dev");
  const response = await get(`/api/riders/${rider.id}/offers`, customer.token);

  expect(response.statusCode).toBe(403);
  expect(response.json().error.code).toBe("FORBIDDEN");
});

test("a rider cannot read another rider's offers", async () => {
  const rider = await register("rider", "one@test.dev");
  const other = await register("rider", "two@test.dev");
  const response = await get(`/api/riders/${other.id}/offers`, rider.token);

  expect(response.statusCode).toBe(403);
  expect(response.json().error.code).toBe("FORBIDDEN");
});

test("a rider can read their own offers", async () => {
  const rider = await register("rider", "own@test.dev");
  const response = await get(`/api/riders/${rider.id}/offers`, rider.token);

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ offers: [] });
});
