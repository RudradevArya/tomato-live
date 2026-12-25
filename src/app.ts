import jwt from "@fastify/jwt";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import Fastify, { type FastifyInstance } from "fastify";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { Redis } from "ioredis";
import { registerAuthRoutes } from "./modules/auth/auth.routes.ts";
import { registerEvalRoutes } from "./modules/eval/eval.routes.ts";
import { startDispatch } from "./modules/dispatch/dispatch.queue.ts";
import { registerHealthRoutes } from "./modules/health/health.routes.ts";
import { registerOrderRoutes } from "./modules/orders/orders.routes.ts";
import { registerPaymentRoutes } from "./modules/payments/payments.routes.ts";
import { registerRiderRoutes } from "./modules/riders/riders.routes.ts";
import { registerSupportRoutes } from "./modules/support/support.routes.ts";
import { registerTrackingRoutes } from "./modules/tracking/tracking.routes.ts";
import type { Config } from "./shared/config.ts";
import { connectDb } from "./shared/db/client.ts";
import { registerErrorHandling } from "./shared/errors.ts";
import { registerRateLimit } from "./shared/rate-limit.ts";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: string;
  }
}

export async function buildApp(config: Config, options = { logger: true }): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);

  // Keep the raw bytes so the payment signature can be checked exactly.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
    request.rawBody = body as string;
    try {
      done(null, body === "" ? null : JSON.parse(body as string));
    } catch (error) {
      done(error as Error);
    }
  });

  const db = connectDb(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
  registerRateLimit(app, redis, config.RATE_LIMIT_PER_MINUTE);
  const dispatch = await startDispatch(db, redis, config.REDIS_URL);
  db.$client.on("error", (error) => app.log.error(error));
  redis.on("error", (error) => app.log.error(error));
  app.addHook("onClose", async () => {
    await dispatch.close();
    redis.disconnect();
    await db.$client.end();
  });

  await app.register(jwt, { secret: config.JWT_SECRET });
  await app.register(swagger, {
    openapi: {
      info: { title: "Tomato Live", version: "0.1.0" },
      components: {
        securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } },
      },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });

  registerHealthRoutes(app, db, redis);
  registerAuthRoutes(app, db);
  registerOrderRoutes(app, db, dispatch, redis);
  registerPaymentRoutes(app, db, config.WEBHOOK_SECRET);
  registerRiderRoutes(app, db, redis, dispatch);
  registerTrackingRoutes(app, db, redis, config.REDIS_URL);
  registerSupportRoutes(app, db, redis, config);
  if (config.EVAL_MODE) registerEvalRoutes(app, db, redis);

  return app;
}
