export const DELAY_REASONS = [
  "PAYMENT_PENDING",
  "RESTAURANT_PREP_DELAY",
  "NO_RIDER_AVAILABLE",
  "DELIVERY_IN_TRANSIT_DELAY",
  "ON_TIME",
] as const;

export type DelayReason = (typeof DELAY_REASONS)[number];

const PREP_LIMIT_MS = 20 * 60 * 1000;
const RIDER_LIMIT_MS = 2 * 60 * 1000;
const DELIVERY_LIMIT_MS = 45 * 60 * 1000;

export function classifyDelay(order: {
  status: string;
  paid: boolean;
  riderId: string | null;
  acceptedAt: Date | null;
  readyAt: Date | null;
  pickedUpAt: Date | null;
  now?: Date;
}): DelayReason {
  const now = order.now ?? new Date();
  if (!order.paid && order.status === "PLACED") return "PAYMENT_PENDING";
  if (order.status === "ACCEPTED" && order.acceptedAt && now.getTime() - order.acceptedAt.getTime() > PREP_LIMIT_MS) {
    return "RESTAURANT_PREP_DELAY";
  }
  if (order.status === "READY" && !order.riderId && order.readyAt && now.getTime() - order.readyAt.getTime() > RIDER_LIMIT_MS) {
    return "NO_RIDER_AVAILABLE";
  }
  if (
    order.status === "PICKED_UP" &&
    order.pickedUpAt &&
    now.getTime() - order.pickedUpAt.getTime() > DELIVERY_LIMIT_MS
  ) {
    return "DELIVERY_IN_TRANSIT_DELAY";
  }
  return "ON_TIME";
}
