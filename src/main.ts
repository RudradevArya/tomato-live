import { buildApp } from "./app.ts";
import { loadConfig } from "./shared/config.ts";
import { migrateDb } from "./shared/db/client.ts";

const config = loadConfig(process.env);
await migrateDb(config.DATABASE_URL);
const app = await buildApp(config);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close());
}

await app.listen({ port: config.PORT, host: "0.0.0.0" });
