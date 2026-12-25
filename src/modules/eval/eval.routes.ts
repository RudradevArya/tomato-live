import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Redis } from "ioredis";
import type { Db } from "../../shared/db/client.ts";
import { errorResponses } from "../../shared/errors.ts";
import { locationSchema } from "../../shared/location.ts";
import { createEvalActors } from "./eval.service.ts";

const count = z.number().int().min(0).max(500);

const actorsBody = z.object({
  riders: count,
  restaurants: count,
  customers: count,
  near: locationSchema,
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

const actorsResponse = z.object({
  riders: z.array(z.object({ id: z.string(), token: z.string(), capacity: z.number() })),
  restaurants: z.array(z.object({ id: z.string(), token: z.string() })),
  customers: z.array(z.object({ id: z.string(), token: z.string() })),
});

export function registerEvalRoutes(app: FastifyInstance, db: Db, redis: Redis): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/eval/actors",
    {
      schema: {
        tags: ["eval"],
        summary: "Create test riders, restaurants and customers",
        body: actorsBody,
        response: { 200: actorsResponse, ...errorResponses },
      },
    },
    async (request) => createEvalActors(app, db, redis, request.body),
  );
}
