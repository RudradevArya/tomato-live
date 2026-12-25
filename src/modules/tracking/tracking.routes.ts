import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { Redis } from "ioredis";
import { z } from "zod";
import { needsToken, requireRole } from "../../shared/auth.ts";
import type { Db } from "../../shared/db/client.ts";
import { errorResponses } from "../../shared/errors.ts";
import { assertCanTrack, buildTrackingEvent, trackingChannel } from "./tracking.service.ts";

function writeEvent(raw: NodeJS.WritableStream, event: string, data: unknown): void {
  raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function registerTrackingRoutes(app: FastifyInstance, db: Db, redis: Redis, redisUrl: string): void {
  app.withTypeProvider<ZodTypeProvider>().get(
    "/api/orders/:id/track",
    {
      preHandler: requireRole("customer", "admin"),
      schema: {
        tags: ["orders"],
        summary: "Watch this order's status, rider location, and ETA",
        security: needsToken,
        params: z.object({ id: z.uuid() }),
        response: {
          200: z.string().describe("A text/event-stream of snapshot and update events"),
          ...errorResponses,
        },
      },
    },
    async (request, reply) => {
      await assertCanTrack(db, { id: request.user.sub, role: request.user.role }, request.params.id);

      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });

      const snapshot = await buildTrackingEvent(db, redis, request.params.id);
      writeEvent(reply.raw, "snapshot", snapshot);

      const subscriber = new Redis(redisUrl, { maxRetriesPerRequest: null });
      await subscriber.subscribe(trackingChannel(request.params.id));
      subscriber.on("message", (_channel, message) => {
        writeEvent(reply.raw, "update", JSON.parse(message));
      });

      const heartbeat = setInterval(() => {
        reply.raw.write(": ping\n\n");
      }, 15_000);

      request.raw.on("close", () => {
        clearInterval(heartbeat);
        subscriber.disconnect();
      });
    },
  );
}
