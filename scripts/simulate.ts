import { createHmac } from "node:crypto";

type Location = { lat: number; lng: number };
type Actor = { id: string; token: string; capacity?: number };
type Order = {
  id: string;
  status: string;
  total: number;
  rider_id: string | null;
  customer_id: string;
};

const BASE = process.env.SIM_BASE ?? "http://localhost:3000";
const SECRET = process.env.WEBHOOK_SECRET ?? "";
const RIDERS = Number(process.env.SIM_RIDERS ?? 100);
const ORDERS = Number(process.env.SIM_ORDERS ?? 200);
const CUSTOMERS = Number(process.env.SIM_CUSTOMERS ?? 20);
const SECONDS = Number(process.env.SIM_SECONDS ?? 120);
const CITY: Location = { lat: 12.9716, lng: 77.5946 };

if (!SECRET) {
  console.error("Set WEBHOOK_SECRET, or run with node --env-file=.env scripts/simulate.ts");
  process.exit(1);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jitter(origin: Location, km: number): Location {
  const dLat = ((Math.random() - 0.5) * 2 * km) / 111;
  const dLng = ((Math.random() - 0.5) * 2 * km) / (111 * Math.cos((origin.lat * Math.PI) / 180));
  return { lat: origin.lat + dLat, lng: origin.lng + dLng };
}

function stepToward(from: Location, to: Location, km: number): Location {
  const dLat = to.lat - from.lat;
  const dLng = to.lng - from.lng;
  const dist = Math.hypot(dLat * 111, dLng * 111 * Math.cos((from.lat * Math.PI) / 180)) || 1;
  const scale = Math.min(1, km / dist);
  return { lat: from.lat + dLat * scale, lng: from.lng + dLng * scale };
}

async function api<T>(
  path: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${BASE}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  const body = text ? (JSON.parse(text) as T) : ({} as T);
  return { status: response.status, body };
}

function sign(raw: string): string {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", SECRET).update(`${timestamp}.${raw}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

async function pay(order: Order): Promise<void> {
  const raw = JSON.stringify({
    id: `evt_sim_${order.id}`,
    type: "payment.succeeded",
    data: { order_id: order.id, amount: order.total },
  });
  const response = await fetch(`${BASE}/api/payments/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": sign(raw) },
    body: raw,
  });
  if (!response.ok) throw new Error(`payment failed for ${order.id}: ${response.status}`);
}

async function main(): Promise<void> {
  const health = await api<{ postgres: string; redis: string }>("/health");
  if (health.status !== 200) throw new Error("API is not healthy. Start it with docker compose up -d --wait");

  const created = await api<{ riders: Actor[]; restaurants: Actor[]; customers: Actor[] }>("/api/eval/actors", {
    method: "POST",
    body: { riders: RIDERS, restaurants: 1, customers: CUSTOMERS, near: CITY, rider_capacity: 2 },
  });
  if (created.status !== 200) {
    throw new Error("POST /api/eval/actors failed. EVAL_MODE must be true.");
  }

  const riders = created.body.riders;
  const restaurant = created.body.restaurants[0]!;
  const customers = created.body.customers;
  const riderById = new Map(riders.map((rider) => [rider.id, rider]));
  const customerById = new Map(customers.map((customer) => [customer.id, customer]));
  const positions = new Map(riders.map((rider, index) => [rider.id, jitter(CITY, 1.5 + (index % 5) * 0.2)]));
  const drops = new Map<string, Location>();
  const assigned = new Map<string, string>();
  const orders: Order[] = [];
  const failures: string[] = [];
  let sseEvents = 0;
  let stop = false;
  const trackAbort = new AbortController();

  const pingAll = async () => {
    await Promise.all(
      riders.map(async (rider) => {
        const here = positions.get(rider.id) ?? CITY;
        await api(`/api/riders/${rider.id}/location`, { method: "POST", token: rider.token, body: here });
      }),
    );
  };

  const moveRiders = () => {
    for (const rider of riders) {
      const here = positions.get(rider.id) ?? CITY;
      const carrying = orders.find((order) => order.rider_id === rider.id && order.status === "PICKED_UP");
      const goingToKitchen = orders.find((order) => order.rider_id === rider.id && order.status === "READY");
      if (carrying) positions.set(rider.id, stepToward(here, drops.get(carrying.id) ?? CITY, 0.6));
      else if (goingToKitchen) positions.set(rider.id, stepToward(here, CITY, 0.6));
      else positions.set(rider.id, jitter(here, 0.15));
    }
  };

  const acceptOffers = async () => {
    await Promise.all(
      riders.map(async (rider) => {
        const listed = await api<{ offers: { offer_id: string; order_id: string }[] }>(
          `/api/riders/${rider.id}/offers`,
          { token: rider.token },
        );
        for (const offer of listed.body.offers ?? []) {
          await api(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, {
            method: "POST",
            token: rider.token,
          });
        }
      }),
    );
  };

  const refreshOrders = async () => {
    const latest = await Promise.all(
      orders.map(async (order) => {
        const customer = customerById.get(order.customer_id)!;
        const got = await api<Order>(`/api/orders/${order.id}`, { token: customer.token });
        return got.body;
      }),
    );
    for (const order of latest) {
      const previous = assigned.get(order.id);
      if (order.rider_id) {
        if (previous && previous !== order.rider_id) {
          failures.push(`order ${order.id} moved from rider ${previous} to ${order.rider_id}`);
        }
        assigned.set(order.id, order.rider_id);
      }
      const index = orders.findIndex((item) => item.id === order.id);
      if (index >= 0) orders[index] = order;
    }

    const load = new Map<string, number>();
    for (const order of orders) {
      if (!order.rider_id || (order.status !== "READY" && order.status !== "PICKED_UP")) continue;
      load.set(order.rider_id, (load.get(order.rider_id) ?? 0) + 1);
    }
    for (const [riderId, count] of load) {
      const capacity = riderById.get(riderId)?.capacity ?? 2;
      if (count > capacity) failures.push(`rider ${riderId} has ${count} active orders, capacity ${capacity}`);
    }
  };

  const advanceDeliveries = async () => {
    for (const order of orders) {
      if (!order.rider_id) continue;
      const rider = riderById.get(order.rider_id);
      if (!rider) continue;
      if (order.status === "READY") {
        await api(`/api/orders/${order.id}/status`, {
          method: "POST",
          token: rider.token,
          body: { status: "PICKED_UP" },
        });
      } else if (order.status === "PICKED_UP") {
        const drop = drops.get(order.id);
        const here = positions.get(rider.id);
        if (drop && here && Math.hypot(drop.lat - here.lat, drop.lng - here.lng) < 0.004) {
          await api(`/api/orders/${order.id}/status`, {
            method: "POST",
            token: rider.token,
            body: { status: "DELIVERED" },
          });
        }
      }
    }
  };

  await pingAll();

  const loops = (async () => {
    while (!stop) {
      moveRiders();
      await pingAll();
      await acceptOffers();
      if (orders.length > 0) {
        await refreshOrders();
        await advanceDeliveries();
      }
      await sleep(2000);
    }
  })();

  const placeOrders = (async () => {
    const gap = Math.max(50, Math.floor((SECONDS * 700) / ORDERS));
    for (let index = 0; index < ORDERS; index += 1) {
      const customer = customers[index % customers.length]!;
      const drop = jitter(CITY, 2.5);
      const placed = await api<Order>("/api/orders", {
        method: "POST",
        token: customer.token,
        headers: { "idempotency-key": `sim-${Date.now()}-${index}` },
        body: {
          restaurant_id: restaurant.id,
          items: [{ name: "Dosa", quantity: 1, price: 80 }],
          drop,
        },
      });
      if (placed.status !== 201) throw new Error(`create order failed: ${placed.status}`);
      drops.set(placed.body.id, drop);
      orders.push({ ...placed.body, customer_id: customer.id });
      await pay(placed.body);
      for (const status of ["ACCEPTED", "READY"] as const) {
        const moved = await api(`/api/orders/${placed.body.id}/status`, {
          method: "POST",
          token: restaurant.token,
          body: { status },
        });
        if (moved.status !== 200) throw new Error(`status ${status} failed for ${placed.body.id}`);
      }
      if (index === 0) {
        void watchTrack(customer.token, placed.body.id, trackAbort.signal, () => {
          sseEvents += 1;
        });
      }
      await sleep(gap);
    }
  })();

  await placeOrders;
  const deadline = Date.now() + SECONDS * 1000;
  while (Date.now() < deadline && orders.some((order) => order.status !== "DELIVERED")) {
    await sleep(1000);
  }
  stop = true;
  trackAbort.abort();
  await loops;
  await refreshOrders();

  const delivered = orders.filter((order) => order.status === "DELIVERED").length;
  const unassigned = orders.filter((order) => !order.rider_id).length;
  console.log(
    JSON.stringify(
      {
        riders: RIDERS,
        orders: ORDERS,
        delivered,
        unassigned,
        double_assignments: failures.filter((line) => line.includes("moved from rider")).length,
        capacity_overflows: failures.filter((line) => line.includes("capacity")).length,
        sse_events: sseEvents,
        failures,
      },
      null,
      2,
    ),
  );
  if (delivered !== ORDERS || failures.length > 0) process.exit(1);
}

async function watchTrack(
  token: string,
  orderId: string,
  signal: AbortSignal,
  onEvent: () => void,
): Promise<void> {
  try {
    const response = await fetch(`${BASE}/api/orders/${orderId}/track`, {
      headers: { authorization: `Bearer ${token}` },
      signal,
    });
    if (!response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (decoder.decode(value).includes("event:")) onEvent();
    }
  } catch (error) {
    if ((error as { name?: string }).name !== "AbortError") throw error;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
