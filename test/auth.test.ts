import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildTestApp } from "./helpers.ts";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildTestApp();
});
afterAll(() => app.close());

const password = "correct-horse";

function post(url: string, payload: object) {
  return app.inject({ method: "POST", url, payload });
}

test("a registered user can log in, whatever the email casing", async () => {
  const registered = await post("/api/auth/register", { email: "asha@test.dev", password, role: "customer" });
  const loggedIn = await post("/api/auth/login", { email: "ASHA@test.dev", password });

  expect(registered.statusCode).toBe(201);
  expect(loggedIn.statusCode).toBe(200);
  expect(loggedIn.json()).toMatchObject({ id: registered.json().id, role: "customer" });
  expect(loggedIn.json().token).toEqual(expect.any(String));
});

test("a wrong password and an unknown email give the same error", async () => {
  await post("/api/auth/register", { email: "ravi@test.dev", password, role: "rider" });
  const wrongPassword = await post("/api/auth/login", { email: "ravi@test.dev", password: "wrong-password" });
  const unknownEmail = await post("/api/auth/login", { email: "nobody@test.dev", password });

  expect(wrongPassword.statusCode).toBe(401);
  expect(wrongPassword.json().error.code).toBe("INVALID_CREDENTIALS");
  expect(unknownEmail.json()).toEqual(wrongPassword.json());
});

test("the same email cannot register twice, even at the same moment", async () => {
  const body = { email: "twice@test.dev", password, role: "customer" };
  const responses = await Promise.all([post("/api/auth/register", body), post("/api/auth/register", body)]);

  expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
});

test("nobody can register as an admin", async () => {
  const response = await post("/api/auth/register", { email: "boss@test.dev", password, role: "admin" });

  expect(response.statusCode).toBe(400);
  expect(response.json().error.code).toBe("VALIDATION_FAILED");
});

test("a restaurant must say where it is", async () => {
  const response = await post("/api/auth/register", { email: "cafe@test.dev", password, role: "restaurant" });

  expect(response.statusCode).toBe(400);
  expect(response.json().error.message).toContain("location");
});
