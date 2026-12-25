import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { signWebhook } from "../src/modules/payments/payments.signature.ts";
import { buildTestApp, testConfig } from "./helpers.ts";

let app: FastifyInstance;
let baseUrl = "";

beforeAll(async () => {
  app = await buildTestApp();
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(() => app.close());

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function readEvents(response: Response, count: number, timeoutMs = 4000) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No stream");
  const decoder = new TextDecoder();
  let buffer = "";
  const events: { event: string; data: Record<string, unknown> }[] = [];
  const deadline = Date.now() + timeoutMs;

  while (events.length < count && Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), deadline - Date.now()),
      ),
    ]);
    if (chunk.done || !chunk.value) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const event = part.match(/^event: (.+)$/m)?.[1];
      const data = part.match(/^data: (.+)$/m)?.[1];
      if (event && data) events.push({ event, data: JSON.parse(data) });
    }
  }
  await reader.cancel();
  return events;
}

test("a customer sees the rider move on the tracking stream", async () => {
  const actors = await app.inject({
    method: "POST",
    url: "/api/eval/actors",
    payload: {
      riders: 1,
      restaurants: 1,
      customers: 2,
      near: { lat: 28.61, lng: 77.21 },
      rider_capacity: 2,
    },
  });
  const people = actors.json();
  const customer = people.customers[0];
  const other = people.customers[1];
  const restaurant = people.restaurants[0];
  const rider = people.riders[0];

  const created = await app.inject({
    method: "POST",
    url: "/api/orders",
    headers: { ...auth(customer.token), "idempotency-key": "track-1" },
    payload: {
      restaurant_id: restaurant.id,
      items: [{ name: "Dosa", quantity: 1, price: 80 }],
      drop: { lat: 28.62, lng: 77.22 },
    },
  });
  const order = created.json();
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
      headers: auth(restaurant.token),
      payload: { status },
    });
  }

  let offer: { offer_id: string } | undefined;
  for (let attempt = 0; attempt < 150 && !offer; attempt += 1) {
    const offers = await app.inject({
      method: "GET",
      url: `/api/riders/${rider.id}/offers`,
      headers: auth(rider.token),
    });
    offer = offers.json().offers[0];
    if (!offer) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!offer) throw new Error("No offer arrived");

  await app.inject({
    method: "POST",
    url: `/api/riders/${rider.id}/offers/${offer.offer_id}/accept`,
    headers: auth(rider.token),
  });

  const blocked = await fetch(`${baseUrl}/api/orders/${order.id}/track`, { headers: auth(other.token) });
  expect(blocked.status).toBe(403);

  const stream = await fetch(`${baseUrl}/api/orders/${order.id}/track`, { headers: auth(customer.token) });
  expect(stream.status).toBe(200);
  expect(stream.headers.get("content-type")).toContain("text/event-stream");

  const reading = readEvents(stream, 2);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await app.inject({
    method: "POST",
    url: `/api/riders/${rider.id}/location`,
    headers: auth(rider.token),
    payload: { lat: 28.615, lng: 77.215 },
  });
  const events = await reading;

  expect(events[0]?.event).toBe("snapshot");
  expect(events[0]?.data.status).toBe("READY");
  expect(events[1]?.event).toBe("update");
  expect(events[1]?.data.location).toEqual({ lat: 28.615, lng: 77.215 });
  expect(events[1]?.data.eta_minutes).toEqual(expect.any(Number));
}, 20_000);
