import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Db } from "../../shared/db/client.ts";
import { offers, orders, users } from "../../shared/db/schema.ts";
import { AppError } from "../../shared/errors.ts";
import { findNearbyRiders } from "../riders/locations.ts";

export const OFFER_SECONDS = 30;
export const RETRY_SECONDS = 2;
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

async function expireStaleOffers(tx: Tx, orderId: string): Promise<void> {
  await tx
    .update(offers)
    .set({ status: "EXPIRED" })
    .where(and(eq(offers.orderId, orderId), eq(offers.status, "PENDING"), sql`${offers.expiresAt} <= now()`));
}

async function tryOffer(db: Db, orderId: string, riderId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order || order.status !== "READY" || order.riderId) return false;

    await expireStaleOffers(tx, orderId);
    const [pending] = await tx
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.orderId, orderId), eq(offers.status, "PENDING")));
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

async function ridersAlreadyOffered(db: Db, orderId: string): Promise<Set<string>> {
  const rows = await db.select({ riderId: offers.riderId }).from(offers).where(eq(offers.orderId, orderId));
  return new Set(rows.map((row) => row.riderId));
}

/** Offers a READY order to the next nearest online rider who still has room. */
export async function offerReadyOrder(db: Db, redis: Redis, orderId: string): Promise<"offered" | "waiting" | "done"> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order || order.status !== "READY" || order.riderId) return "done";

  await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (locked) await expireStaleOffers(tx, orderId);
  });

  const [pending] = await db
    .select({ id: offers.id })
    .from(offers)
    .where(and(eq(offers.orderId, orderId), eq(offers.status, "PENDING"), sql`${offers.expiresAt} > now()`));
  if (pending) return "waiting";

  const [restaurant] = await db.select().from(users).where(eq(users.id, order.restaurantId));
  if (restaurant?.lat == null || restaurant.lng == null) return "waiting";

  const nearby = await findNearbyRiders(redis, { lat: restaurant.lat, lng: restaurant.lng }, SEARCH_RADIUS_KM);
  const tried = await ridersAlreadyOffered(db, orderId);
  const fresh = nearby.filter((rider) => !tried.has(rider.id));
  const candidates = fresh.length > 0 ? fresh : nearby;

  for (const rider of candidates) {
    if (await tryOffer(db, orderId, rider.id)) return "offered";
  }
  return "waiting";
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

export async function rejectOffer(db: Db, riderId: string, offerId: string): Promise<{ order_id: string }> {
  return db.transaction(async (tx) => {
    const [offer] = await tx.select().from(offers).where(eq(offers.id, offerId)).for("update");
    if (!offer || offer.riderId !== riderId) throw new AppError("NOT_FOUND");
    if (offer.status !== "PENDING") throw new AppError("OFFER_TAKEN");
    await tx.update(offers).set({ status: "WITHDRAWN" }).where(eq(offers.id, offerId));
    return { order_id: offer.orderId };
  });
}

export async function withdrawPendingOffers(tx: Tx, orderId: string): Promise<void> {
  await tx
    .update(offers)
    .set({ status: "WITHDRAWN" })
    .where(and(eq(offers.orderId, orderId), eq(offers.status, "PENDING")));
}

export async function readyOrdersWithoutRider(db: Db): Promise<string[]> {
  const rows = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.status, "READY"), isNull(orders.riderId)));
  return rows.map((row) => row.id);
}
