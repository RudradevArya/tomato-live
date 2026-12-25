import { Redis } from "ioredis";
import { Client } from "pg";
import { migrateDb } from "../src/shared/db/client.ts";
import { adminDatabaseUrl, testConfig, testDatabaseName } from "./helpers.ts";

/** Gives every test run a clean database, separate from the development one. */
export default async function setup(): Promise<void> {
  const client = new Client({ connectionString: adminDatabaseUrl });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS ${testDatabaseName} WITH (FORCE)`);
  await client.query(`CREATE DATABASE ${testDatabaseName}`);
  await client.end();
  await migrateDb(testConfig.DATABASE_URL);

  const redis = new Redis(testConfig.REDIS_URL);
  await redis.flushdb();
  redis.disconnect();
}
