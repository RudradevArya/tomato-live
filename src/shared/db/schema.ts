import { doublePrecision, integer, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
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
