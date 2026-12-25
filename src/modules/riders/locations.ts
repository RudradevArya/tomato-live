import type { Redis } from "ioredis";
import type { Location } from "../../shared/location.ts";

const GEO_KEY = "riders:locations";
const SEEN_KEY = "riders:seen";
export const OFFLINE_AFTER_SECONDS = 60;

export async function saveRiderLocation(
  redis: Redis,
  riderId: string,
  location: Location,
  seenAt = Date.now(),
): Promise<void> {
  await redis
    .multi()
    .geoadd(GEO_KEY, location.lng, location.lat, riderId)
    .zadd(SEEN_KEY, seenAt, riderId)
    .exec();
}

export async function getRiderLocation(redis: Redis, riderId: string): Promise<Location | null> {
  const [position] = await redis.geopos(GEO_KEY, riderId);
  if (!position) return null;
  return {
    lng: Math.round(Number(position[0]) * 1e5) / 1e5,
    lat: Math.round(Number(position[1]) * 1e5) / 1e5,
  };
}

export async function findNearbyRiders(
  redis: Redis,
  near: Location,
  radiusKm: number,
  now = Date.now(),
): Promise<{ id: string; distanceKm: number }[]> {
  const matches = (await redis.geosearch(
    GEO_KEY,
    "FROMLONLAT",
    near.lng,
    near.lat,
    "BYRADIUS",
    radiusKm,
    "km",
    "ASC",
    "WITHDIST",
  )) as [string, string][];

  const cutoff = now - OFFLINE_AFTER_SECONDS * 1000;
  const online: { id: string; distanceKm: number }[] = [];
  for (const [id, distance] of matches) {
    const seenAt = Number(await redis.zscore(SEEN_KEY, id));
    if (seenAt >= cutoff) online.push({ id, distanceKm: Number(distance) });
  }
  return online;
}
