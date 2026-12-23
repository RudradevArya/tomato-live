import "@fastify/jwt";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { AppError } from "./errors.ts";
import type { Role } from "./roles.ts";

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: { sub: string; role: Role };
    user: { sub: string; role: Role };
  }
}

/** Marks a route as needing a token in the docs. */
export const needsToken = [{ bearerAuth: [] }];

export function signToken(app: FastifyInstance, user: { id: string; role: Role }): string {
  return app.jwt.sign({ sub: user.id, role: user.role }, { expiresIn: "24h" });
}

/** Lets a request through only if it has a valid token for one of these roles. */
export function requireRole(...roles: Role[]) {
  return async (request: FastifyRequest): Promise<void> => {
    try {
      await request.jwtVerify();
    } catch {
      throw new AppError("UNAUTHENTICATED");
    }
    if (!roles.includes(request.user.role)) throw new AppError("FORBIDDEN");
  };
}

/** Stops users from acting as someone else. Use after requireRole on routes with :id. */
export async function requireSelfOrAdmin(request: FastifyRequest): Promise<void> {
  const { id } = request.params as { id: string };
  if (request.user.role !== "admin" && request.user.sub !== id) throw new AppError("FORBIDDEN");
}
