import type { Role } from "../../shared/roles.ts";

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "READY",
  "PICKED_UP",
  "DELIVERED",
  "CANCELLED",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

const NEXT: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ["ACCEPTED", "CANCELLED"],
  ACCEPTED: ["READY", "CANCELLED"],
  READY: ["PICKED_UP", "CANCELLED"],
  PICKED_UP: ["DELIVERED"],
  DELIVERED: [],
  CANCELLED: [],
};

const ACTORS: Record<OrderStatus, readonly Role[]> = {
  PLACED: [],
  ACCEPTED: ["restaurant", "admin"],
  READY: ["restaurant", "admin"],
  PICKED_UP: ["rider", "admin"],
  DELIVERED: ["rider", "admin"],
  CANCELLED: ["customer", "restaurant", "admin"],
};

export function canTransition(from: OrderStatus, to: OrderStatus): boolean {
  return NEXT[from].includes(to);
}

export function roleMaySet(role: Role, status: OrderStatus): boolean {
  return ACTORS[status].includes(role);
}

export function orderTotal(items: { quantity: number; price: number }[]): number {
  const paise = items.reduce((sum, item) => sum + Math.round(item.price * 100) * item.quantity, 0);
  return paise / 100;
}
