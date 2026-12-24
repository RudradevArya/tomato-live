import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import { Redis as RedisClient } from "ioredis";
import type { Db } from "../../shared/db/client.ts";
import { offerReadyOrder } from "./dispatch.service.ts";

const QUEUE_NAME = "dispatch";

export type DispatchQueue = {
  enqueue: (orderId: string) => Promise<void>;
  close: () => Promise<void>;
};

export function startDispatch(db: Db, redis: Redis, redisUrl: string): DispatchQueue {
  // BullMQ needs its own connections, separate from the app's Redis client.
  const queueConnection = new RedisClient(redisUrl, { maxRetriesPerRequest: null });
  const workerConnection = new RedisClient(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue(QUEUE_NAME, { connection: queueConnection });
  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      await offerReadyOrder(db, redis, job.data.orderId as string);
    },
    { connection: workerConnection },
  );
  const ready = worker.waitUntilReady();

  return {
    async enqueue(orderId) {
      await ready;
      await queue.add("offer", { orderId }, { jobId: orderId, removeOnComplete: true, removeOnFail: 50 });
    },
    async close() {
      await worker.close();
      await queue.close();
      queueConnection.disconnect();
      workerConnection.disconnect();
    },
  };
}
