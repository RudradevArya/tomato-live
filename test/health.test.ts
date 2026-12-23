import { afterEach, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/shared/config.ts";

const config = loadConfig({
  DATABASE_URL: "postgres://tomato:tomato@localhost:5432/tomato",
  REDIS_URL: "redis://localhost:6379",
  ...process.env,
});

let app: FastifyInstance;
afterEach(() => app.close());

test("reports both databases as up", async () => {
  app = await buildApp(config, { logger: false });
  const response = await app.inject("/health");

  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ postgres: "up", redis: "up" });
});

test("returns 503 when Postgres is unreachable", async () => {
  const unreachable = { ...config, DATABASE_URL: "postgres://tomato:tomato@localhost:1/tomato" };
  app = await buildApp(unreachable, { logger: false });
  const response = await app.inject("/health");

  expect(response.statusCode).toBe(503);
  expect(response.json()).toEqual({ postgres: "down", redis: "up" });
});

test("lists the health route in the API docs", async () => {
  app = await buildApp(config, { logger: false });
  const response = await app.inject("/docs/json");

  expect(response.json().paths).toHaveProperty("/health");
});
