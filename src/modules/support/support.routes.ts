import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { Redis } from "ioredis";
import { z } from "zod";
import { needsToken, requireRole } from "../../shared/auth.ts";
import type { Config } from "../../shared/config.ts";
import type { Db } from "../../shared/db/client.ts";
import { errorResponses } from "../../shared/errors.ts";
import { DELAY_REASONS } from "./delay.ts";
import { askModel, emptyFacts, enforceAskLimit, loadOrderFacts, templateAnswer } from "./support.service.ts";

const askSchema = z.object({
  question: z.string().min(1).max(300),
  order_id: z.uuid().optional(),
});

const answerSchema = z.object({
  answer: z.string(),
  order_id: z.string().nullable(),
  status: z.string().nullable(),
  delay_reason: z.enum(DELAY_REASONS).nullable(),
});

export function registerSupportRoutes(app: FastifyInstance, db: Db, redis: Redis, config: Config): void {
  app.withTypeProvider<ZodTypeProvider>().post(
    "/api/support/ask",
    {
      preHandler: requireRole("customer", "admin"),
      schema: {
        tags: ["support"],
        summary: "Ask about an order using live order data",
        security: needsToken,
        body: askSchema,
        response: { 200: answerSchema, ...errorResponses },
      },
    },
    async (request) => {
      await enforceAskLimit(redis, request.user.sub, config.SUPPORT_ASKS_PER_HOUR);
      const actor = { id: request.user.sub, role: request.user.role };
      const facts = await loadOrderFacts(db, redis, actor, request.body.order_id);
      const modelled = await askModel(
        config,
        request.body.question,
        async (orderId) => {
          try {
            return await loadOrderFacts(db, redis, actor, orderId ?? request.body.order_id);
          } catch {
            return emptyFacts(orderId ?? request.body.order_id ?? null);
          }
        },
        request.body.order_id,
      ).catch(() => null);
      return {
        answer: modelled ?? templateAnswer(facts),
        order_id: facts.order_id,
        status: facts.status,
        delay_reason: facts.delay_reason,
      };
    },
  );
}
