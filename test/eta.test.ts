import { expect, test } from "vitest";
import { distanceKm, estimateEtaMinutes } from "../src/modules/tracking/eta.ts";

const restaurant = { lat: 12.97, lng: 77.59 };
const nearby = { lat: 12.971, lng: 77.591 };
const drop = { lat: 12.98, lng: 77.6 };

test("a farther point is a longer distance", () => {
  expect(distanceKm(restaurant, nearby)).toBeLessThan(distanceKm(restaurant, drop));
});

test("before pickup the ETA includes the ride to the restaurant and then the customer", () => {
  const toRestaurantOnly = estimateEtaMinutes({
    status: "READY",
    rider: nearby,
    restaurant,
    drop: null,
  });
  const fullTrip = estimateEtaMinutes({
    status: "READY",
    rider: nearby,
    restaurant,
    drop,
  });

  expect(toRestaurantOnly).toBeGreaterThan(0);
  expect(fullTrip).toBeGreaterThan(toRestaurantOnly ?? 0);
});

test("after pickup the ETA is only the ride to the customer", () => {
  const before = estimateEtaMinutes({ status: "READY", rider: nearby, restaurant, drop });
  const after = estimateEtaMinutes({ status: "PICKED_UP", rider: nearby, restaurant, drop });

  expect(after).toBeGreaterThan(0);
  expect(after).toBeLessThan(before ?? 0);
});

test("a delivered order has no remaining ETA", () => {
  expect(estimateEtaMinutes({ status: "DELIVERED", rider: nearby, restaurant, drop })).toBe(0);
});
