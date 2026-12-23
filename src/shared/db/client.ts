import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "./schema.ts";

const migrationsFolder = fileURLToPath(new URL("../../../drizzle", import.meta.url));

export function connectDb(url: string) {
  // Requests fail quickly instead of hanging when the database is down.
  const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 2000 });
  return drizzle({ client: pool, schema });
}

export type Db = ReturnType<typeof connectDb>;

export async function migrateDb(url: string): Promise<void> {
  const db = connectDb(url);
  try {
    await migrate(db, { migrationsFolder });
  } finally {
    await db.$client.end();
  }
}
