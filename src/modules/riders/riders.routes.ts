import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { z } from "zod";
import { needsToken, requireRole, requireSelfOrAdmin } from "../../shared/auth.ts";
import { errorResponses } from "../../shared/errors.ts";
import { locationSchema } from "../../shared/location.ts";
import type { Db } from "../../shared/db/client.ts";
import type { DispatchQueue } from "../dispatch/dispatch.queue.ts";
import { acceptOffer, listPendingOffers, rejectOffer } from "../dispatch/dispatch.service.ts";
import { publishOrderTracking, publishRiderTracking } from "../tracking/tracking.service.ts";
import { saveRiderLocation } from "./locations.ts";

const offersSchema = z.object({
  offers: z.array(z.object({ offer_id: z.string(), order_id: z.string() })),
});

export function registerRiderRoutes(app: FastifyInstance, db: Db, redis: Redis, dispatch: DispatchQueue): void {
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
    async (request) => listPendingOffers(db, request.params.id),
  );

  routes.post(
    "/api/riders/:id/offers/:offerId/accept",
    {
      preHandler: [requireRole("rider", "admin"), requireSelfOrAdmin],
      schema: {
        tags: ["riders"],
        summary: "Accept a pending offer",
        security: needsToken,
        params: z.object({ id: z.uuid(), offerId: z.uuid() }),
        response: {
          200: z.object({ order_id: z.string(), rider_id: z.string(), status: z.string() }),
          ...errorResponses,
        },
      },
    },
    async (request) => {
      const accepted = await acceptOffer(db, request.params.id, request.params.offerId);
      await publishRiderTracking(db, redis, request.params.id);
      return accepted;
    },
  );

  routes.post(
    "/api/riders/:id/offers/:offerId/reject",
    {
      preHandler: [requireRole("rider", "admin"), requireSelfOrAdmin],
      schema: {
        tags: ["riders"],
        summary: "Reject a pending offer",
        security: needsToken,
        params: z.object({ id: z.uuid(), offerId: z.uuid() }),
        response: { 200: z.object({ order_id: z.string() }), ...errorResponses },
      },
    },
    async (request) => {
      const rejected = await rejectOffer(db, request.params.id, request.params.offerId);
      await dispatch.enqueue(rejected.order_id);
      return rejected;
    },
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
      await publishRiderTracking(db, redis, request.params.id);
      return { id: request.params.id, ...request.body };
    },
  );
}
