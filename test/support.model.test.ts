import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildTestApp } from "./helpers.ts";

let app: FastifyInstance;
const originalFetch = globalThis.fetch;
const calls: { tools?: { function: { name: string } }[]; messages?: { role: string }[] }[] = [];

beforeAll(async () => {
  globalThis.fetch = (async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as (typeof calls)[number];
    calls.push(body);
    if (calls.length === 1) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                tool_calls: [
                  { id: "call_1", type: "function", function: { name: "get_order", arguments: "{}" } },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: "Your order is PLACED." } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  app = await buildTestApp({ LLM_API_KEY: "test-key" });
});

afterAll(async () => {
  await app.close();
  globalThis.fetch = originalFetch;
});

test("support asks the model to call get_order before answering", async () => {
  const people = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {
      riders: 0,
      restaurants: 1,
      customers: 1,
      near: { lat: 12.97, lng: 77.59 },
    },
  });
  const actors = people.json() as {
    restaurants: { id: string }[];
    customers: { token: string }[];
  };
  const created = await app.inject({
    method: "POST",
    url: "/api/orders",
    headers: {
      authorization: `Bearer ${actors.customers[0]!.token}`,
      "idempotency-key": "support-tool-1",
    },
    payload: {
      restaurant_id: actors.restaurants[0]!.id,
      items: [{ name: "Dosa", quantity: 1, price: 80 }],
    },
  });

  const answer = await app.inject({
    method: "POST",
    url: "/api/support/ask",
    headers: { authorization: `Bearer ${actors.customers[0]!.token}` },
    payload: { question: "Where is my order?", order_id: created.json().id },
  });

  expect(answer.statusCode).toBe(200);
  expect(answer.json().status).toBe("PLACED");
  expect(answer.json().answer).toBe("Your order is PLACED.");
  expect(calls).toHaveLength(2);
  expect(calls[0]?.tools?.[0]?.function.name).toBe("get_order");
  expect(calls[1]?.messages?.some((message) => message.role === "tool")).toBe(true);
});
