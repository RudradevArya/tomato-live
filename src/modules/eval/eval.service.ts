import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { signToken } from "../../shared/auth.ts";
import type { Db } from "../../shared/db/client.ts";
import { users } from "../../shared/db/schema.ts";
import type { Location } from "../../shared/location.ts";
import type { Role } from "../../shared/roles.ts";
import { saveRiderLocation } from "../riders/locations.ts";

type ActorRequest = {
  riders: number;
  restaurants: number;
  customers: number;
  near: Location;
  rider_capacity: number;
};

async function createActors(
  db: Db,
  role: Role,
  count: number,
  extra: { lat?: number; lng?: number; capacity?: number },
) {
  if (count === 0) return [];
  return db
    .insert(users)
    .values(Array.from({ length: count }, () => ({ role, ...extra })))
    .returning({ id: users.id, capacity: users.capacity });
}

export async function createEvalActors(app: FastifyInstance, db: Db, redis: Redis, input: ActorRequest) {
  const riders = await createActors(db, "rider", input.riders, {
    ...input.near,
    capacity: input.rider_capacity,
  });
  const restaurants = await createActors(db, "restaurant", input.restaurants, input.near);
  const customers = await createActors(db, "customer", input.customers, {});

  // Test riders start online near the given point, then go offline after 60 seconds without a ping.
  for (const rider of riders) await saveRiderLocation(redis, rider.id, input.near);

  return {
    riders: riders.map((rider) => ({
      id: rider.id,
      token: signToken(app, { id: rider.id, role: "rider" }),
      capacity: rider.capacity ?? input.rider_capacity,
    })),
    restaurants: restaurants.map((restaurant) => ({
      id: restaurant.id,
      token: signToken(app, { id: restaurant.id, role: "restaurant" }),
    })),
    customers: customers.map((customer) => ({
      id: customer.id,
      token: signToken(app, { id: customer.id, role: "customer" }),
    })),
  };
}
