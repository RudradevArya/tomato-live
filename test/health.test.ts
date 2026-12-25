import type { FastifyInstance } from "fastify";
import { afterEach, expect, test } from "vitest";
import { buildTestApp } from "./helpers.ts";

let app: FastifyInstance;
afterEach(() => app.close());

test("reports both databases as up", async () => {
  app = await buildTestApp();
  const response = await app.inject("/health");

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ postgres: "up", redis: "up" });
});

test("returns 503 when Postgres is unreachable", async () => {
  app = await buildTestApp({ DATABASE_URL: "postgres://tomato:tomato@localhost:1/tomato" });
  const response = await app.inject("/health");

  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({ postgres: "down", redis: "up" });
});

test("lists the health route in the API docs", async () => {
  app = await buildTestApp();
  const response = await app.inject("/docs/json");

  expect(response.json().paths).toHaveProperty("/health");
});
