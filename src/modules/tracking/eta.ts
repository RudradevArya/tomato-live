import type { Location } from "../../shared/location.ts";
import type { OrderStatus } from "../orders/orders.rules.ts";

const ROAD_FACTOR = 1.3;
const CITY_SPEED_KMH = 22;
const PREP_MINUTES = 10;

export function distanceKm(from: Location, to: Location): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(to.lat - from.lat);
  const dLng = toRad(to.lng - from.lng);
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function travelMinutes(from: Location, to: Location): number {
  return ((distanceKm(from, to) * ROAD_FACTOR) / CITY_SPEED_KMH) * 60;
}

/** Minutes until delivery. Null when there is not enough location data. */
export function estimateEtaMinutes(input: {
  status: OrderStatus;
  rider: Location | null;
  restaurant: Location | null;
  drop: Location | null;
}): number | null {
  if (input.status === "DELIVERED" || input.status === "CANCELLED") return 0;
  if (!input.rider) return null;

  let minutes = 0;
  if (input.status !== "PICKED_UP") {
    if (!input.restaurant) return null;
    minutes += PREP_MINUTES + travelMinutes(input.rider, input.restaurant);
    if (input.drop) minutes += travelMinutes(input.restaurant, input.drop);
  } else {
    if (!input.drop) return null;
    minutes += travelMinutes(input.rider, input.drop);
  }
  return Math.max(1, Math.round(minutes));
}
