import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { needsToken, requireRole, requireSelfOrAdmin } from "../../shared/auth.ts";
import { errorResponses } from "../../shared/errors.ts";

const offersSchema = z.object({
  offers: z.array(z.object({ offer_id: z.string(), order_id: z.string() })),
});

export function registerRiderRoutes(app: FastifyInstance): void {
  app.withTypeProvider<ZodTypeProvider>().get(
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
}
