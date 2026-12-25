import { expect, test } from "vitest";
import { canTransition, orderTotal, roleMaySet } from "../src/modules/orders/orders.rules.ts";

test("only the next status, or a cancel before pickup, is allowed", () => {
  expect(canTransition("PLACED", "ACCEPTED")).toBe(true);
  expect(canTransition("PLACED", "READY")).toBe(false);
  expect(canTransition("READY", "CANCELLED")).toBe(true);
  expect(canTransition("PICKED_UP", "CANCELLED")).toBe(false);
  expect(canTransition("DELIVERED", "ACCEPTED")).toBe(false);
});

test("each role may only set its own statuses", () => {
  expect(roleMaySet("restaurant", "ACCEPTED")).toBe(true);
  expect(roleMaySet("customer", "READY")).toBe(false);
  expect(roleMaySet("rider", "PICKED_UP")).toBe(true);
  expect(roleMaySet("customer", "CANCELLED")).toBe(true);
  expect(roleMaySet("rider", "CANCELLED")).toBe(false);
});

test("the total is quantity times price, in rupees", () => {
  expect(orderTotal([{ quantity: 2, price: 120.5 }, { quantity: 1, price: 40 }])).toBe(281);
});
