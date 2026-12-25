import { buildApp } from "../src/app.ts";
import { type Config, loadConfig } from "../src/shared/config.ts";

const server = process.env.TEST_DATABASE_SERVER ?? "postgres://tomato:tomato@localhost:5432";

export const adminDatabaseUrl = `${server}/postgres`;
export const testDatabaseName = "tomato_test";

export const testConfig = loadConfig({
  DATABASE_URL: `${server}/${testDatabaseName}`,
  REDIS_URL: process.env.TEST_REDIS_URL ?? "redis://localhost:6379/1",
  JWT_SECRET: "test-secret-that-is-long-enough-for-tests",
  EVAL_MODE: "true",
  WEBHOOK_SECRET: "test-webhook-secret",
  LLM_API_KEY: "",
});

export function buildTestApp(overrides: Partial<Config> = {}) {
  return buildApp({ ...testConfig, ...overrides }, { logger: false });
}
