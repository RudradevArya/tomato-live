import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, { type FastifyInstance } from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { Redis } from "ioredis";
import { Pool } from "pg";
import { registerHealthRoutes } from "./modules/health/health.routes.ts";
import type { Config } from "./shared/config.ts";
import { registerErrorHandling } from "./shared/errors.ts";

export async function buildApp(config: Config, options = { logger: true }): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);

  // Requests fail quickly instead of hanging when a database is down.
  const db = new Pool({ connectionString: config.DATABASE_URL, connectionTimeoutMillis: 2000 });
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
  db.on("error", (error) => app.log.error(error));
  redis.on("error", (error) => app.log.error(error));
  app.addHook("onClose", async () => {
    redis.disconnect();
    await db.end();
  });

  await app.register(swagger, {
    openapi: { info: { title: "Tomato Live", version: "0.1.0" } },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });

  registerHealthRoutes(app, db, redis);

  return app;
}
