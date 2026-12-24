import { expect, test } from "vitest";
import { signWebhook, verifyWebhookSignature } from "../src/modules/payments/payments.signature.ts";

const secret = "whsec_aiopen_r2_test";
const body = '{"id":"evt_1","type":"payment.succeeded"}';
const now = 1_800_000_000;

test("a freshly signed body is accepted", () => {
  const header = signWebhook(secret, now, body);
  expect(verifyWebhookSignature(secret, header, body, now)).toBe(true);
});

test("a changed body or a wrong secret is rejected", () => {
  const header = signWebhook(secret, now, body);
  expect(verifyWebhookSignature(secret, header, body + " ", now)).toBe(false);
  expect(verifyWebhookSignature("other-secret", header, body, now)).toBe(false);
});

test("a signature older than 5 minutes is rejected", () => {
  const header = signWebhook(secret, now - 301, body);
  expect(verifyWebhookSignature(secret, header, body, now)).toBe(false);
});
