import { sql } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { ORDER_STATUSES } from "../../modules/orders/orders.rules.ts";
import { ROLES } from "../roles.ts";

export const roleEnum = pgEnum("role", ROLES);

export const users = pgTable("users", {
  id: uuid().primaryKey().defaultRandom(),
  role: roleEnum().notNull(),
  // Test actors get a token directly, so they have no email or password.
  email: text().unique(),
  passwordHash: text("password_hash"),
  // Where a restaurant is. Rider positions live in Redis.
  lat: doublePrecision(),
  lng: doublePrecision(),
  // How many orders a rider can carry at once.
  capacity: integer(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const orderStatusEnum = pgEnum("order_status", ORDER_STATUSES);

export type OrderItem = { name: string; quantity: number; price: number };

export const orders = pgTable(
  "orders",
  {
    id: uuid().primaryKey().defaultRandom(),
    customerId: uuid("customer_id")
      .notNull()
      .references(() => users.id),
    restaurantId: uuid("restaurant_id")
      .notNull()
      .references(() => users.id),
    riderId: uuid("rider_id").references(() => users.id),
    status: orderStatusEnum().notNull().default("PLACED"),
    // Stored in paise so totals stay exact. The API shows rupees.
    totalPaise: integer("total_paise").notNull(),
    items: jsonb().$type<OrderItem[]>().notNull(),
    dropLat: doublePrecision("drop_lat"),
    dropLng: doublePrecision("drop_lng"),
    paid: boolean().notNull().default(false),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    pickedUpAt: timestamp("picked_up_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (table) => [unique("orders_customer_idempotency").on(table.customerId, table.idempotencyKey)],
);

export const OFFER_STATUSES = ["PENDING", "ACCEPTED", "EXPIRED", "WITHDRAWN"] as const;
export const offerStatusEnum = pgEnum("offer_status", OFFER_STATUSES);

export const offers = pgTable(
  "offers",
  {
    id: uuid().primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    riderId: uuid("rider_id")
      .notNull()
      .references(() => users.id),
    status: offerStatusEnum().notNull().default("PENDING"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Two offers with the same batch id are one route for one rider.
    batchId: uuid("batch_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("offers_one_pending_per_order")
      .on(table.orderId)
      .where(sql`${table.status} = 'PENDING'`),
  ],
);

export const paymentEvents = pgTable("payment_events", {
  id: text().primaryKey(),
  orderId: uuid("order_id")
    .notNull()
    .references(() => orders.id),
  amountPaise: integer("amount_paise").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
});
