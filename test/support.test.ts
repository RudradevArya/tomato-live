import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildTestApp } from "./helpers.ts";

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
      riders: 0,
      restaurants: 1,
      customers: 2,
      near: { lat: 12.97, lng: 77.59 },
    },
  });
  return response.json() as {
    restaurants: { id: string; token: string }[];
    customers: { id: string; token: string }[];
  };
}

test("support reports the real status and does not invent a missing order", async () => {
  const people = await actors();
  const customer = people.customers[0]!;
  const created = await app.inject({
    method: "POST",
    url: "/api/orders",
    headers: { authorization: `Bearer ${customer.token}`, "idempotency-key": "support-1" },
    payload: {
      restaurant_id: people.restaurants[0]!.id,
      items: [{ name: "Dosa", quantity: 1, price: 80 }],
    },
  });

  const answer = await app.inject({
    method: "POST",
    url: "/api/support/ask",
    headers: { authorization: `Bearer ${customer.token}` },
    payload: { question: "Where is my order?", order_id: created.json().id },
  });
  expect(answer.statusCode).toBe(200);
  expect(answer.json().status).toBe("PLACED");
  expect(answer.json().delay_reason).toBe("PAYMENT_PENDING");
  expect(answer.json().answer).toContain("PLACED");

  const missing = await app.inject({
    method: "POST",
    url: "/api/support/ask",
    headers: { authorization: `Bearer ${customer.token}` },
    payload: { question: "Where is my order?", order_id: "11111111-1111-4111-8111-111111111111" },
  });
  expect(missing.statusCode).toBe(200);
  expect(missing.json().status).toBeNull();
  expect(missing.json().answer).toContain("do not have");
});

test("a customer cannot ask about another customer's order", async () => {
  const people = await actors();
  const created = await app.inject({
    method: "POST",
    url: "/api/orders",
    headers: { authorization: `Bearer ${people.customers[0]!.token}`, "idempotency-key": "support-2" },
    payload: {
      restaurant_id: people.restaurants[0]!.id,
      items: [{ name: "Dosa", quantity: 1, price: 80 }],
    },
  });

  const stolen = await app.inject({
    method: "POST",
    url: "/api/support/ask",
    headers: { authorization: `Bearer ${people.customers[1]!.token}` },
    payload: { question: "Where is my order?", order_id: created.json().id },
  });
  expect(stolen.statusCode).toBe(404);
});
