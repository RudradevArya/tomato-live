import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { z } from "zod";
import { needsToken, requireRole, requireSelfOrAdmin } from "../../shared/auth.ts";
import { errorResponses } from "../../shared/errors.ts";
import { locationSchema } from "../../shared/location.ts";
import { saveRiderLocation } from "./locations.ts";

const offersSchema = z.object({
  offers: z.array(z.object({ offer_id: z.string(), order_id: z.string() })),
});

export function registerRiderRoutes(app: FastifyInstance, redis: Redis): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();

  routes.get(
    "/api/riders/:id/offers",
    {
      preHandler: [requireRole("rider", "admin"), requireSelfOrAdmin],
      schema: {
        tags: ["riders"],
        summary: "List this rider's pending offers",
        security: needsToken,
        params: z.object({ id: z.uuid() }),
        response: { 200: offersSchema, ...errorResponses },
      },
    },
    // Offers arrive with dispatch. Until then the list is empty.
    async () => ({ offers: [] }),
  );

  routes.post(
    "/api/riders/:id/location",
    {
      preHandler: [requireRole("rider", "admin"), requireSelfOrAdmin],
      schema: {
        tags: ["riders"],
        summary: "Record a rider's latest location",
        security: needsToken,
        params: z.object({ id: z.uuid() }),
        body: locationSchema,
        response: { 200: z.object({ id: z.string(), lat: z.number(), lng: z.number() }), ...errorResponses },
      },
    },
    async (request) => {
      await saveRiderLocation(redis, request.params.id, request.body);
      return { id: request.params.id, ...request.body };
    },
  );
}
