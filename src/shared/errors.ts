import type { FastifyError, FastifyInstance } from "fastify";
import { hasZodFastifySchemaValidationErrors } from "fastify-type-provider-zod";
import { z } from "zod";

export const ERRORS = {
  BAD_REQUEST: { status: 400, message: "The request could not be read" },
  VALIDATION_FAILED: { status: 400, message: "The request is not valid" },
  UNAUTHENTICATED: { status: 401, message: "Log in first: the token is missing or not valid" },
  INVALID_CREDENTIALS: { status: 401, message: "Wrong email or password" },
  FORBIDDEN: { status: 403, message: "You are not allowed to do this" },
  NOT_FOUND: { status: 404, message: "Not found" },
  EMAIL_TAKEN: { status: 409, message: "This email is already registered" },
  IDEMPOTENCY_CONFLICT: { status: 409, message: "This Idempotency-Key was already used with a different order" },
  ILLEGAL_TRANSITION: { status: 409, message: "The order cannot move to that status" },
  INVALID_SIGNATURE: { status: 401, message: "The payment signature is missing or not valid" },
  AMOUNT_MISMATCH: { status: 409, message: "The paid amount does not match the order total" },
  PAYMENT_REQUIRED: { status: 409, message: "The order cannot be accepted until it is paid" },
  OFFER_EXPIRED: { status: 409, message: "This offer has expired" },
  OFFER_TAKEN: { status: 409, message: "This offer is no longer available" },
  RIDER_FULL: { status: 409, message: "This rider is already at capacity" },
  RATE_LIMITED: { status: 429, message: "Too many support questions. Try again later" },
  INTERNAL: { status: 500, message: "Something went wrong" },
} as const;

export type ErrorCode = keyof typeof ERRORS;

export const errorBodySchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

/** Add to a route's responses so its errors show up in the docs. */
export const errorResponses = { "4xx": errorBodySchema };

export class AppError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string = ERRORS[code].message) {
    super(message);
    this.code = code;
  }
}

function toAppError(error: FastifyError | AppError): AppError {
  if (error instanceof AppError) return error;
  if (hasZodFastifySchemaValidationErrors(error)) {
    return new AppError("VALIDATION_FAILED", error.message);
  }
  const isClientError = error.statusCode !== undefined && error.statusCode < 500;
  return new AppError(isClientError ? "BAD_REQUEST" : "INTERNAL");
}

/** Every failure in the app leaves through here, so all errors look the same. */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setNotFoundHandler(() => {
    throw new AppError("NOT_FOUND");
  });

  app.setErrorHandler<FastifyError | AppError>((error, request, reply) => {
    const { code, message } = toAppError(error);
    if (code === "INTERNAL") request.log.error(error);
    return reply.status(ERRORS[code].status).send({ error: { code, message } });
  });
}
