import { and, eq, inArray } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Db } from "../../shared/db/client.ts";
import { orders, users } from "../../shared/db/schema.ts";
import { AppError } from "../../shared/errors.ts";
import type { Role } from "../../shared/roles.ts";
import { getRiderLocation } from "../riders/locations.ts";
import { estimateEtaMinutes } from "./eta.ts";

export type TrackingEvent = {
  order_id: string;
  status: string;
  rider_id: string | null;
  location: { lat: number; lng: number } | null;
  eta_minutes: number | null;
};

export function trackingChannel(orderId: string): string {
  return `order:${orderId}`;
}

export async function buildTrackingEvent(db: Db, redis: Redis, orderId: string): Promise<TrackingEvent> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order) throw new AppError("NOT_FOUND");

  const [restaurant] = await db.select().from(users).where(eq(users.id, order.restaurantId));
  const rider = order.riderId ? await getRiderLocation(redis, order.riderId) : null;
  const restaurantLocation =
    restaurant?.lat == null || restaurant.lng == null ? null : { lat: restaurant.lat, lng: restaurant.lng };
  const drop = order.dropLat == null || order.dropLng == null ? null : { lat: order.dropLat, lng: order.dropLng };

  return {
    order_id: order.id,
    status: order.status,
    rider_id: order.riderId,
    location: rider,
    eta_minutes: estimateEtaMinutes({
      status: order.status,
      rider,
      restaurant: restaurantLocation,
      drop,
    }),
  };
}

export async function publishOrderTracking(db: Db, redis: Redis, orderId: string): Promise<void> {
  const event = await buildTrackingEvent(db, redis, orderId);
  await redis.publish(trackingChannel(orderId), JSON.stringify(event));
}

export async function publishRiderTracking(db: Db, redis: Redis, riderId: string): Promise<void> {
  const active = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.riderId, riderId), inArray(orders.status, ["READY", "PICKED_UP"])));
  for (const order of active) await publishOrderTracking(db, redis, order.id);
}

export async function assertCanTrack(
  db: Db,
  actor: { id: string; role: Role },
  orderId: string,
): Promise<void> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order) throw new AppError("NOT_FOUND");
  if (actor.role === "admin") return;
  if (actor.role === "customer" && order.customerId === actor.id) return;
  throw new AppError("FORBIDDEN");
}
