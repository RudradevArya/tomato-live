import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { needsToken, requireRole, signToken } from "../../shared/auth.ts";
import type { Db } from "../../shared/db/client.ts";
import { errorResponses } from "../../shared/errors.ts";
import { locationSchema } from "../../shared/location.ts";
import { ROLES } from "../../shared/roles.ts";
import { logIn, registerUser } from "./auth.service.ts";

const loginSchema = z.object({
  email: z.email().toLowerCase(),
  password: z.string().min(8).max(200),
});

const registerSchema = loginSchema
  .extend({
    // Nobody can sign themselves up as an admin.
    role: z.enum(ROLES).exclude(["admin"]),
    location: locationSchema.optional(),
  })
  .refine((body) => body.role !== "restaurant" || body.location, {
    path: ["location"],
    message: "A restaurant needs a location",
  });

const sessionSchema = z.object({ id: z.string(), role: z.enum(ROLES), token: z.string() });
const meSchema = z.object({ id: z.string(), role: z.enum(ROLES) });

export function registerAuthRoutes(app: FastifyInstance, db: Db): void {
  const routes = app.withTypeProvider<ZodTypeProvider>();

  routes.post(
    "/api/auth/register",
    {
      schema: {
        tags: ["auth"],
        summary: "Create a customer, restaurant or rider account",
        body: registerSchema,
        response: { 201: sessionSchema, ...errorResponses },
      },
    },
    async (request, reply) => {
      const user = await registerUser(db, request.body);
      return reply.status(201).send({ ...user, token: signToken(app, user) });
    },
  );

  routes.post(
    "/api/auth/login",
    {
      schema: {
        tags: ["auth"],
        summary: "Log in and get a token",
        body: loginSchema,
        response: { 200: sessionSchema, ...errorResponses },
      },
    },
    async (request) => {
      const user = await logIn(db, request.body);
      return { ...user, token: signToken(app, user) };
    },
  );

  routes.get(
    "/api/me",
    {
      preHandler: requireRole(...ROLES),
      schema: {
        tags: ["auth"],
        summary: "Show who the current token belongs to",
        security: needsToken,
        response: { 200: meSchema, ...errorResponses },
      },
    },
    async (request) => ({ id: request.user.sub, role: request.user.role }),
  );
}
