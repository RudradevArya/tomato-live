import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { needsToken, requireRole } from "../../shared/auth.ts";
import type { Db } from "../../shared/db/client.ts";
import { AppError, errorResponses } from "../../shared/errors.ts";
import { locationSchema } from "../../shared/location.ts";
import { ORDER_STATUSES } from "./orders.rules.ts";
import type { DispatchQueue } from "../dispatch/dispatch.queue.ts";
import { changeOrderStatus, createOrder, getOrder } from "./orders.service.ts";
import type { Redis } from "ioredis";
import { publishOrderTracking } from "../tracking/tracking.service.ts";

const itemSchema = z.object({
  name: z.string().min(1).max(200),
  quantity: z.number().int().min(1).max(50),
  price: z.number().positive().max(100_000),
});

const createOrderSchema = z.object({
  restaurant_id: z.uuid(),
  items: z.array(itemSchema).min(1).max(50),
  drop: locationSchema.optional(),
});

const orderSchema = z.object({
  id: z.string(),
  status: z.enum(ORDER_STATUSES),
  total: z.number(),
  customer_id: z.string(),
  restaurant_id: z.string(),
  rider_id: z.string().nullable(),
  items: z.array(itemSchema),
  paid: z.boolean(),
  drop: locationSchema.nullable(),
  placed_at: z.string(),
  accepted_at: z.string().nullable(),
  ready_at: z.string().nullable(),
  picked_up_at: z.string().nullable(),
  delivered_at: z.string().nullable(),
  cancelled_at: z.string().nullable(),
});

export function registerOrderRoutes(app: FastifyInstance, db: Db, dispatch: DispatchQueue, redis: Redis): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();

  routes.post(
    "/api/orders",
    {
      preHandler: requireRole("customer"),
      schema: {
        tags: ["orders"],
        summary: "Place an order. The same Idempotency-Key returns the same order.",
        security: needsToken,
        headers: z.object({ "idempotency-key": z.string().min(1).max(200) }),
        body: createOrderSchema,
        response: { 200: orderSchema, 201: orderSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const key = request.headers["idempotency-key"];
      if (!key) throw new AppError("VALIDATION_FAILED", "Idempotency-Key is required");
      const { order, created } = await createOrder(db, request.user.sub, key, request.body);
      return reply.status(created ? 201 : 200).send(order);
    },
  );

  routes.get(
    "/api/orders/:id",
    {
      preHandler: requireRole("customer", "restaurant", "rider", "admin"),
      schema: {
        tags: ["orders"],
        summary: "Get one order",
        security: needsToken,
        params: z.object({ id: z.uuid() }),
        response: { 200: orderSchema, ...errorResponses },
      },
    },
    async (request) => getOrder(db, { id: request.user.sub, role: request.user.role }, request.params.id),
  );

  routes.post(
    "/api/orders/:id/status",
    {
      preHandler: requireRole("customer", "restaurant", "rider", "admin"),
      schema: {
        tags: ["orders"],
        summary: "Move an order to the next status, or cancel it",
        security: needsToken,
        params: z.object({ id: z.uuid() }),
        body: z.object({ status: z.enum(ORDER_STATUSES) }),
        response: { 200: orderSchema, ...errorResponses },
      },
    },
    async (request) => {
      const order = await changeOrderStatus(
        db,
        { id: request.user.sub, role: request.user.role },
        request.params.id,
        request.body.status,
      );
      // Matching runs in the worker. This request only queues the job.
      if (order.status === "READY") await dispatch.enqueue(order.id);
      await publishOrderTracking(db, redis, order.id);
      return order;
    },
  );
}
