import { desc, eq } from "drizzle-orm";
import type { Redis } from "ioredis";
import type { Db } from "../../shared/db/client.ts";
import { offers, orders } from "../../shared/db/schema.ts";
import { AppError } from "../../shared/errors.ts";
import type { Role } from "../../shared/roles.ts";
import { buildTrackingEvent } from "../tracking/tracking.service.ts";
import { classifyDelay, type DelayReason } from "./delay.ts";

export type OrderFacts = {
  found: boolean;
  order_id: string | null;
  status: string | null;
  paid: boolean | null;
  rider_assigned: boolean;
  eta_minutes: number | null;
  delay_reason: DelayReason | null;
  placed_at: string | null;
  accepted_at: string | null;
  ready_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  offers: { status: string; rider_id: string }[];
};

export async function loadOrderFacts(
  db: Db,
  redis: Redis,
  actor: { id: string; role: Role },
  orderId?: string,
): Promise<OrderFacts> {
  const [order] = orderId
    ? await db.select().from(orders).where(eq(orders.id, orderId))
    : await db.select().from(orders).where(eq(orders.customerId, actor.id)).orderBy(desc(orders.placedAt)).limit(1);

  if (!order) {
    return emptyFacts(orderId ?? null);
  }
  if (actor.role !== "admin" && order.customerId !== actor.id) throw new AppError("NOT_FOUND");

  const tracking = await buildTrackingEvent(db, redis, order.id);
  const history = await db
    .select({ status: offers.status, rider_id: offers.riderId })
    .from(offers)
    .where(eq(offers.orderId, order.id));

  return {
    found: true,
    order_id: order.id,
    status: order.status,
    paid: order.paid,
    rider_assigned: order.riderId !== null,
    eta_minutes: tracking.eta_minutes,
    delay_reason: classifyDelay({
      status: order.status,
      paid: order.paid,
      riderId: order.riderId,
      acceptedAt: order.acceptedAt,
      readyAt: order.readyAt,
      pickedUpAt: order.pickedUpAt,
    }),
    placed_at: order.placedAt.toISOString(),
    accepted_at: order.acceptedAt?.toISOString() ?? null,
    ready_at: order.readyAt?.toISOString() ?? null,
    picked_up_at: order.pickedUpAt?.toISOString() ?? null,
    delivered_at: order.deliveredAt?.toISOString() ?? null,
    offers: history,
  };
}

function emptyFacts(orderId: string | null): OrderFacts {
  return {
    found: false,
    order_id: orderId,
    status: null,
    paid: null,
    rider_assigned: false,
    eta_minutes: null,
    delay_reason: null,
    placed_at: null,
    accepted_at: null,
    ready_at: null,
    picked_up_at: null,
    delivered_at: null,
    offers: [],
  };
}

export function templateAnswer(facts: OrderFacts): string {
  if (!facts.found) return "I do not have that order.";
  if (!facts.rider_assigned) {
    return `Order ${facts.order_id} is ${facts.status}. No rider is assigned yet.`;
  }
  const eta = facts.eta_minutes === null ? "ETA is not available." : `ETA is about ${facts.eta_minutes} minutes.`;
  return `Order ${facts.order_id} is ${facts.status}. ${eta}`;
}

export async function askModel(
  config: { LLM_API_KEY: string; LLM_BASE_URL: string; LLM_MODEL: string; LLM_MAX_TOKENS: number },
  question: string,
  facts: OrderFacts,
): Promise<string | null> {
  if (!config.LLM_API_KEY) return null;

  const response = await fetch(`${config.LLM_BASE_URL.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.LLM_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: config.LLM_MODEL,
      max_tokens: config.LLM_MAX_TOKENS,
      temperature: 0,
      messages: [
        {
          role: "system",
          content:
            "Answer only from the order facts JSON. If a field is null or found is false, say you do not know or do not have that order. Never invent a status, rider, or ETA. Keep the answer under 40 words.",
        },
        { role: "user", content: `${question}\n\nOrder facts:\n${JSON.stringify(facts)}` },
      ],
    }),
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const text = body.choices?.[0]?.message?.content?.trim();
  return text || null;
}

export async function enforceAskLimit(redis: Redis, userId: string, limit: number): Promise<void> {
  const key = `support:asks:${userId}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 3600);
  if (count > limit) throw new AppError("RATE_LIMITED");
}
