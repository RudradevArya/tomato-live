import Fastify from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { expect, test } from "vitest";
import { z } from "zod";
import { registerErrorHandling } from "../src/shared/errors.ts";

function buildTestApp() {
  const app = Fastify().withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);
  app.post("/echo", { schema: { body: z.object({ name: z.string() }) } }, (request) => request.body);
  app.get("/crash", () => {
    throw new Error("database password is hunter2");
  });
  return app;
}

test("an unknown route returns NOT_FOUND", async () => {
  const response = await buildTestApp().inject("/nowhere");

  expect(response.statusCode).toBe(404);
  expect(response.json()).toEqual({ error: { code: "NOT_FOUND", message: "Not found" } });
});

test("a wrong field returns VALIDATION_FAILED and names the field", async () => {
  const response = await buildTestApp().inject({ method: "POST", url: "/echo", payload: { name: 1 } });

  expect(response.statusCode).toBe(400);
  expect(response.json().error.code).toBe("VALIDATION_FAILED");
  expect(response.json().error.message).toContain("name");
});

test("broken JSON returns BAD_REQUEST", async () => {
  const response = await buildTestApp().inject({
    method: "POST",
    url: "/echo",
    headers: { "content-type": "application/json" },
    payload: "{broken",
  });

  expect(response.statusCode).toBe(400);
  expect(response.json().error.code).toBe("BAD_REQUEST");
});

test("a crash does not leak its details", async () => {
  const response = await buildTestApp().inject("/crash");

  expect(response.statusCode).toBe(500);
  expect(response.json()).toEqual({ error: { code: "INTERNAL", message: "Something went wrong" } });
});
