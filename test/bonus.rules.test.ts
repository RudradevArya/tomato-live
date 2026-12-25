import { expect, test } from "vitest";
import { rankRiders, surgeIsOn } from "../src/modules/dispatch/dispatch.rules.ts";

test("surge starts when ready orders outnumber online riders", () => {
  expect(surgeIsOn(3, 2)).toBe(true);
  expect(surgeIsOn(2, 2)).toBe(false);
});

test("during surge the rider with more spare room is preferred", () => {
  const ranked = rankRiders(
    [
      { id: "near", distanceKm: 0.2, spare: 1 },
      { id: "free", distanceKm: 1.5, spare: 2 },
    ],
    true,
  );
  expect(ranked[0]?.id).toBe("free");
});

test("without surge the nearer rider stays first", () => {
  const ranked = rankRiders(
    [
      { id: "near", distanceKm: 0.2, spare: 1 },
      { id: "free", distanceKm: 1.5, spare: 2 },
    ],
    false,
  );
  expect(ranked[0]?.id).toBe("near");
});
