import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Db } from "../../shared/db/client.ts";
import { AppError, errorResponses } from "../../shared/errors.ts";
import { applyPaymentEvent } from "./payments.service.ts";
import { verifyWebhookSignature } from "./payments.signature.ts";

const webhookSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  data: z.object({
    order_id: z.uuid(),
    amount: z.number().positive(),
  }),
});

export function registerPaymentRoutes(app: FastifyInstance, db: Db, webhookSecret: string): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/payments/webhook",
    {
      schema: {
        tags: ["payments"],
        summary: "Receive a signed payment event",
        headers: z.object({ "x-signature": z.string().optional() }),
        body: webhookSchema,
        response: { 200: z.object({ received: z.boolean() }), ...errorResponses },
      },
    },
    async (request) => {
      const rawBody = request.rawBody;
      if (!rawBody || !verifyWebhookSignature(webhookSecret, request.headers["x-signature"], rawBody)) {
        throw new AppError("INVALID_SIGNATURE");
      }
      return applyPaymentEvent(db, request.body);
    },
  );
}
