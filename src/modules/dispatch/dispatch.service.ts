import { and, eq, inArray, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Db } from "../../shared/db/client.ts";
import { offers, orders, users } from "../../shared/db/schema.ts";
import { AppError } from "../../shared/errors.ts";
import { findNearbyRiders } from "../riders/locations.ts";

export const OFFER_SECONDS = 30;
const SEARCH_RADIUS_KM = 20;
const ACTIVE_STATUSES = ["READY", "PICKED_UP"] as const;

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function riderLoad(tx: Tx, riderId: string): Promise<number> {
  const [active] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(orders)
    .where(and(eq(orders.riderId, riderId), inArray(orders.status, [...ACTIVE_STATUSES])));
  const [pending] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(offers)
    .where(
      and(eq(offers.riderId, riderId), eq(offers.status, "PENDING"), sql`${offers.expiresAt} > now()`),
    );
  return (active?.count ?? 0) + (pending?.count ?? 0);
}

async function tryOffer(db: Db, orderId: string, riderId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order || order.status !== "READY" || order.riderId) return false;

    const [pending] = await tx
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.orderId, orderId), eq(offers.status, "PENDING"), sql`${offers.expiresAt} > now()`));
    if (pending) return false;

    const [rider] = await tx.select().from(users).where(eq(users.id, riderId)).for("update");
    if (!rider || rider.role !== "rider" || rider.capacity === null) return false;
    if ((await riderLoad(tx, riderId)) >= rider.capacity) return false;

    await tx.insert(offers).values({
      orderId,
      riderId,
      expiresAt: new Date(Date.now() + OFFER_SECONDS * 1000),
    });
    return true;
  });
}

/** Offers a READY order to the nearest online rider who still has room. */
export async function offerReadyOrder(db: Db, redis: Redis, orderId: string): Promise<void> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order || order.status !== "READY" || order.riderId) return;

  const [restaurant] = await db.select().from(users).where(eq(users.id, order.restaurantId));
  if (restaurant?.lat == null || restaurant.lng == null) return;

  const nearby = await findNearbyRiders(redis, { lat: restaurant.lat, lng: restaurant.lng }, SEARCH_RADIUS_KM);
  for (const rider of nearby) {
    if (await tryOffer(db, orderId, rider.id)) return;
  }
}

export async function listPendingOffers(db: Db, riderId: string) {
  const rows = await db
    .select({ offer_id: offers.id, order_id: offers.orderId })
    .from(offers)
    .where(and(eq(offers.riderId, riderId), eq(offers.status, "PENDING"), sql`${offers.expiresAt} > now()`));
  return { offers: rows };
}

export async function acceptOffer(db: Db, riderId: string, offerId: string) {
  return db.transaction(async (tx) => {
    const [offer] = await tx.select().from(offers).where(eq(offers.id, offerId));
    if (!offer || offer.riderId !== riderId) throw new AppError("NOT_FOUND");

    const [order] = await tx.select().from(orders).where(eq(orders.id, offer.orderId)).for("update");
    const [lockedOffer] = await tx.select().from(offers).where(eq(offers.id, offerId)).for("update");
    if (!order || !lockedOffer) throw new AppError("NOT_FOUND");
    if (lockedOffer.status !== "PENDING") throw new AppError("OFFER_TAKEN");

    const stillOpen = await tx
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.id, offerId), sql`${offers.expiresAt} > now()`));
    if (stillOpen.length === 0) throw new AppError("OFFER_EXPIRED");
    if (order.status !== "READY" || order.riderId) throw new AppError("OFFER_TAKEN");

    const [rider] = await tx.select().from(users).where(eq(users.id, riderId)).for("update");
    if (!rider || rider.capacity === null) throw new AppError("NOT_FOUND");

    const [active] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(orders)
      .where(and(eq(orders.riderId, riderId), inArray(orders.status, [...ACTIVE_STATUSES])));
    if ((active?.count ?? 0) >= rider.capacity) throw new AppError("RIDER_FULL");

    await tx.update(offers).set({ status: "ACCEPTED" }).where(eq(offers.id, offerId));
    const [updated] = await tx.update(orders).set({ riderId }).where(eq(orders.id, order.id)).returning();
    if (!updated) throw new AppError("INTERNAL");
    return { order_id: updated.id, rider_id: riderId, status: updated.status };
  });
}

export async function withdrawPendingOffers(tx: Tx, orderId: string): Promise<void> {
  await tx
    .update(offers)
    .set({ status: "WITHDRAWN" })
    .where(and(eq(offers.orderId, orderId), eq(offers.status, "PENDING")));
}
