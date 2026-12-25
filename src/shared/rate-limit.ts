import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { AppError } from "./errors.ts";

const OPEN_PATHS = ["/health", "/docs", "/api/eval/actors", "/api/payments/webhook"];

function isOpen(url: string): boolean {
  return OPEN_PATHS.some((path) => url === path || url.startsWith(`${path}/`) || url.startsWith(`${path}?`));
}

export function registerRateLimit(app: FastifyInstance, redis: Redis, limit: number): void {
  app.addHook("preHandler", async (request) => {
    if (isOpen(request.url)) return;

    let key = `rate:ip:${request.ip}`;
    const header = request.headers.authorization;
    if (header?.startsWith("Bearer ")) {
      try {
        const token = app.jwt.decode<{ sub?: string }>(header.slice(7));
        if (token?.sub) key = `rate:user:${token.sub}`;
      } catch {
        // A bad token is rejected later by the route. Count it by IP for now.
      }
    }

    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 60);
    if (count > limit) throw new AppError("RATE_LIMITED", "Too many requests. Try again in a minute");
  });
}
