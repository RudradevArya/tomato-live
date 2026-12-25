import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Db } from "../../shared/db/client.ts";
import { offers, orders, users } from "../../shared/db/schema.ts";
import { AppError } from "../../shared/errors.ts";
import { distanceKm } from "../tracking/eta.ts";
import { findNearbyRiders } from "../riders/locations.ts";
import { rankRiders, surgeIsOn } from "./dispatch.rules.ts";

export const OFFER_SECONDS = 30;
export const RETRY_SECONDS = 2;
const SEARCH_RADIUS_KM = 20;
const SURGE_RADIUS_KM = 30;
const BATCH_DROP_KM = 1.5;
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

async function riderSpare(db: Db, riderId: string): Promise<number> {
  const [rider] = await db.select({ capacity: users.capacity }).from(users).where(eq(users.id, riderId));
  if (!rider?.capacity) return 0;
  const active = await db
    .select({ id: orders.id })
    .from(orders)
    .where(and(eq(orders.riderId, riderId), inArray(orders.status, [...ACTIVE_STATUSES])));
  const pending = await db
    .select({ id: offers.id })
    .from(offers)
    .where(and(eq(offers.riderId, riderId), eq(offers.status, "PENDING"), sql`${offers.expiresAt} > now()`));
  return rider.capacity - active.length - pending.length;
}

async function findBatchPartner(db: Db, order: typeof orders.$inferSelect) {
  if (order.dropLat == null || order.dropLng == null) return null;
  const others = await db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.restaurantId, order.restaurantId),
        eq(orders.status, "READY"),
        isNull(orders.riderId),
        sql`${orders.id} <> ${order.id}`,
        sql`${orders.dropLat} is not null`,
      ),
    );

  let best: (typeof others)[number] | null = null;
  let bestKm = BATCH_DROP_KM;
  for (const other of others) {
    if (other.dropLat == null || other.dropLng == null) continue;
    const [pending] = await db
      .select({ id: offers.id })
      .from(offers)
      .where(and(eq(offers.orderId, other.id), eq(offers.status, "PENDING"), sql`${offers.expiresAt} > now()`));
    if (pending) continue;
    const km = distanceKm(
      { lat: order.dropLat, lng: order.dropLng },
      { lat: other.dropLat, lng: other.dropLng },
    );
    if (km <= bestKm) {
      best = other;
      bestKm = km;
    }
  }
  return best;
}

async function tryBatchOffer(db: Db, orderId: string, partnerId: string, riderId: string): Promise<boolean> {
  const [firstId, secondId] = [orderId, partnerId].sort();
  return db.transaction(async (tx) => {
    const [first] = await tx.select().from(orders).where(eq(orders.id, firstId!)).for("update");
    const [second] = await tx.select().from(orders).where(eq(orders.id, secondId!)).for("update");
    if (!first || !second) return false;
    if (first.status !== "READY" || second.status !== "READY" || first.riderId || second.riderId) return false;

    await expireStaleOffers(tx, first.id);
    await expireStaleOffers(tx, second.id);
    const pending = await tx
      .select({ id: offers.id })
      .from(offers)
      .where(and(inArray(offers.orderId, [first.id, second.id]), eq(offers.status, "PENDING")));
    if (pending.length > 0) return false;

    const [rider] = await tx.select().from(users).where(eq(users.id, riderId)).for("update");
    if (!rider || rider.role !== "rider" || rider.capacity === null) return false;
    if ((await riderLoad(tx, riderId)) + 2 > rider.capacity) return false;

    const batchId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + OFFER_SECONDS * 1000);
    await tx.insert(offers).values([
      { orderId: first.id, riderId, expiresAt, batchId },
      { orderId: second.id, riderId, expiresAt, batchId },
    ]);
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

  const readyWaiting = await readyOrdersWithoutRider(db);
  const nearbyAll = await findNearbyRiders(
    redis,
    { lat: restaurant.lat, lng: restaurant.lng },
    SEARCH_RADIUS_KM,
  );
  const surge = surgeIsOn(readyWaiting.length, nearbyAll.length);
  const nearby = surge
    ? await findNearbyRiders(redis, { lat: restaurant.lat, lng: restaurant.lng }, SURGE_RADIUS_KM)
    : nearbyAll;

  const scored = [];
  for (const rider of nearby) {
    scored.push({ ...rider, spare: await riderSpare(db, rider.id) });
  }
  const ranked = rankRiders(scored, surge);
  const tried = await ridersAlreadyOffered(db, orderId);
  const fresh = ranked.filter((rider) => !tried.has(rider.id));
  const candidates = fresh.length > 0 ? fresh : ranked;
  const partner = await findBatchPartner(db, order);

  for (const rider of candidates) {
    if (partner && rider.spare >= 2 && (await tryBatchOffer(db, orderId, partner.id, rider.id))) {
      return "offered";
    }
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
    const batch = lockedOffer.batchId
      ? await tx
          .select()
          .from(offers)
          .where(and(eq(offers.batchId, lockedOffer.batchId), eq(offers.status, "PENDING")))
      : [lockedOffer];
    const needed = batch.length;
    if ((active?.count ?? 0) + needed > rider.capacity) throw new AppError("RIDER_FULL");

    for (const item of batch) {
      const [batchOrder] = await tx.select().from(orders).where(eq(orders.id, item.orderId)).for("update");
      if (!batchOrder || batchOrder.status !== "READY" || batchOrder.riderId) throw new AppError("OFFER_TAKEN");
      await tx.update(offers).set({ status: "ACCEPTED" }).where(eq(offers.id, item.id));
      await tx.update(orders).set({ riderId }).where(eq(orders.id, item.orderId));
    }

    return { order_id: order.id, rider_id: riderId, status: order.status };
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
