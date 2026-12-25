import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Db } from "../../shared/db/client.ts";
import { orders, users, type OrderItem } from "../../shared/db/schema.ts";
import { AppError } from "../../shared/errors.ts";
import type { Location } from "../../shared/location.ts";
import type { Role } from "../../shared/roles.ts";
import { withdrawPendingOffers } from "../dispatch/dispatch.service.ts";
import { canTransition, orderTotal, roleMaySet, type OrderStatus } from "./orders.rules.ts";

type Actor = { id: string; role: Role };
type NewOrder = { restaurant_id: string; items: OrderItem[]; drop?: Location | undefined };

const STATUS_TIME = {
  ACCEPTED: "acceptedAt",
  READY: "readyAt",
  PICKED_UP: "pickedUpAt",
  DELIVERED: "deliveredAt",
  CANCELLED: "cancelledAt",
} as const;

function hashRequest(body: NewOrder): string {
  return createHash("sha256").update(JSON.stringify(body)).digest("hex");
}

function toOrderJson(order: typeof orders.$inferSelect) {
  return {
    id: order.id,
    status: order.status,
    total: order.totalPaise / 100,
    customer_id: order.customerId,
    restaurant_id: order.restaurantId,
    rider_id: order.riderId,
    items: order.items,
    paid: order.paid,
    drop: order.dropLat === null || order.dropLng === null ? null : { lat: order.dropLat, lng: order.dropLng },
    placed_at: order.placedAt.toISOString(),
    accepted_at: order.acceptedAt?.toISOString() ?? null,
    ready_at: order.readyAt?.toISOString() ?? null,
    picked_up_at: order.pickedUpAt?.toISOString() ?? null,
    delivered_at: order.deliveredAt?.toISOString() ?? null,
    cancelled_at: order.cancelledAt?.toISOString() ?? null,
  };
}

function canSee(actor: Actor, order: typeof orders.$inferSelect): boolean {
  if (actor.role === "admin") return true;
  if (actor.role === "customer") return order.customerId === actor.id;
  if (actor.role === "restaurant") return order.restaurantId === actor.id;
  return order.riderId === actor.id;
}

function canAct(actor: Actor, order: typeof orders.$inferSelect, status: OrderStatus): boolean {
  if (!roleMaySet(actor.role, status)) return false;
  if (actor.role === "admin") return true;
  if (actor.role === "customer") return order.customerId === actor.id;
  if (actor.role === "restaurant") return order.restaurantId === actor.id;
  return order.riderId === actor.id;
}

export async function createOrder(db: Db, customerId: string, key: string, body: NewOrder) {
  const [restaurant] = await db.select().from(users).where(eq(users.id, body.restaurant_id));
  if (!restaurant || restaurant.role !== "restaurant") throw new AppError("NOT_FOUND", "Restaurant not found");

  const requestHash = hashRequest(body);
  const [created] = await db
    .insert(orders)
    .values({
      customerId,
      restaurantId: body.restaurant_id,
      totalPaise: Math.round(orderTotal(body.items) * 100),
      items: body.items,
      dropLat: body.drop?.lat,
      dropLng: body.drop?.lng,
      idempotencyKey: key,
      requestHash,
    })
    .onConflictDoNothing({ target: [orders.customerId, orders.idempotencyKey] })
    .returning();

  if (created) return { order: toOrderJson(created), created: true };

  const [existing] = await db
    .select()
    .from(orders)
    .where(and(eq(orders.customerId, customerId), eq(orders.idempotencyKey, key)));
  if (!existing) throw new AppError("INTERNAL");
  if (existing.requestHash !== requestHash) throw new AppError("IDEMPOTENCY_CONFLICT");
  return { order: toOrderJson(existing), created: false };
}

export async function getOrder(db: Db, actor: Actor, orderId: string) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order) throw new AppError("NOT_FOUND");
  if (!canSee(actor, order)) throw new AppError("FORBIDDEN");
  return toOrderJson(order);
}

export async function changeOrderStatus(db: Db, actor: Actor, orderId: string, status: OrderStatus) {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order) throw new AppError("NOT_FOUND");
    if (!canAct(actor, order, status)) throw new AppError("FORBIDDEN");
    if (!canTransition(order.status, status)) throw new AppError("ILLEGAL_TRANSITION");
    if (status === "ACCEPTED" && !order.paid) throw new AppError("PAYMENT_REQUIRED");
    if ((status === "PICKED_UP" || status === "DELIVERED") && order.riderId !== actor.id && actor.role !== "admin") {
      throw new AppError("FORBIDDEN");
    }
    if ((status === "PICKED_UP" || status === "DELIVERED") && !order.riderId) {
      throw new AppError("ILLEGAL_TRANSITION", "This order has no rider yet");
    }
    if (status === "CANCELLED") await withdrawPendingOffers(tx, orderId);

    const stamp = STATUS_TIME[status as keyof typeof STATUS_TIME];
    const [updated] = await tx
      .update(orders)
      .set({ status, [stamp]: new Date() })
      .where(eq(orders.id, orderId))
      .returning();
    if (!updated) throw new AppError("INTERNAL");
    return toOrderJson(updated);
  });
}
