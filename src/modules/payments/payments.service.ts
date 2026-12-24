import { eq } from "drizzle-orm";
import type { Db } from "../../shared/db/client.ts";
import { orders, paymentEvents } from "../../shared/db/schema.ts";
import { AppError } from "../../shared/errors.ts";

type PaymentEvent = {
  id: string;
  type: string;
  data: { order_id: string; amount: number };
};

export async function applyPaymentEvent(db: Db, event: PaymentEvent) {
  if (event.type !== "payment.succeeded") return { received: true };

  return db.transaction(async (tx) => {
    const [seen] = await tx.select().from(paymentEvents).where(eq(paymentEvents.id, event.id));
    if (seen) return { received: true };

    const [order] = await tx.select().from(orders).where(eq(orders.id, event.data.order_id)).for("update");
    if (!order) throw new AppError("NOT_FOUND", "Order not found");

    const amountPaise = Math.round(event.data.amount * 100);
    if (amountPaise !== order.totalPaise) throw new AppError("AMOUNT_MISMATCH");

    await tx.insert(paymentEvents).values({
      id: event.id,
      orderId: order.id,
      amountPaise,
    });

    if (!order.paid) {
      await tx.update(orders).set({ paid: true, paidAt: new Date() }).where(eq(orders.id, order.id));
    }
    return { received: true };
  });
}
