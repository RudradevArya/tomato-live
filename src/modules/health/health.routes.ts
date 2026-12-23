import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { z } from "zod";
import type { Db } from "../../shared/db/client.ts";

const state = z.enum(["up", "down"]);
const healthSchema = z.object({ postgres: state, redis: state });

async function check(ping: Promise<unknown>): Promise<z.infer<typeof state>> {
  try {
    await ping;
    return "up";
  } catch {
    return "down";
  }
}

export function registerHealthRoutes(app: FastifyInstance, db: Db, redis: Redis): void {
  app.withTypeProvider<ZodTypeProvider>().get(
    "/health",
    {
      schema: {
        tags: ["health"],
        summary: "Check that Postgres and Redis are reachable",
        response: { 200: healthSchema, 503: healthSchema },
      },
    },
    async (_request, reply) => {
      const [postgres, redisState] = await Promise.all([
        check(db.$client.query("SELECT 1")),
        check(redis.ping()),
      ]);
      const healthy = postgres === "up" && redisState === "up";
      return reply.status(healthy ? 200 : 503).send({ postgres, redis: redisState });
    },
  );
}
