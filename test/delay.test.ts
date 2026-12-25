import { expect, test } from "vitest";
import { classifyDelay } from "../src/modules/support/delay.ts";

const now = new Date("2026-12-25T12:00:00Z");

test("an unpaid placed order is payment pending", () => {
  expect(classifyDelay({ status: "PLACED", paid: false, riderId: null, acceptedAt: null, readyAt: null, pickedUpAt: null, now })).toBe(
    "PAYMENT_PENDING",
  );
});

test("a long accepted order is a restaurant delay", () => {
  expect(
    classifyDelay({
      status: "ACCEPTED",
      paid: true,
      riderId: null,
      acceptedAt: new Date("2026-12-25T11:30:00Z"),
      readyAt: null,
      pickedUpAt: null,
      now,
    }),
  ).toBe("RESTAURANT_PREP_DELAY");
});

test("a ready order with no rider is no rider available", () => {
  expect(
    classifyDelay({
      status: "READY",
      paid: true,
      riderId: null,
      acceptedAt: now,
      readyAt: new Date("2026-12-25T11:50:00Z"),
      pickedUpAt: null,
      now,
    }),
  ).toBe("NO_RIDER_AVAILABLE");
});

test("a long pickup is a delivery delay", () => {
  expect(
    classifyDelay({
      status: "PICKED_UP",
      paid: true,
      riderId: "rider",
      acceptedAt: now,
      readyAt: now,
      pickedUpAt: new Date("2026-12-25T11:00:00Z"),
      now,
    }),
  ).toBe("DELIVERY_IN_TRANSIT_DELAY");
});

test("a fresh order is on time", () => {
  expect(
    classifyDelay({
      status: "READY",
      paid: true,
      riderId: "rider",
      acceptedAt: now,
      readyAt: now,
      pickedUpAt: null,
      now,
    }),
  ).toBe("ON_TIME");
});
