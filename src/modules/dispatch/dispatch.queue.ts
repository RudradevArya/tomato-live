import { Queue, Worker } from "bullmq";
import type { Redis } from "ioredis";
import { Redis as RedisClient } from "ioredis";
import type { Db } from "../../shared/db/client.ts";
import { OFFER_SECONDS, RETRY_SECONDS, offerReadyOrder, readyOrdersWithoutRider } from "./dispatch.service.ts";

const QUEUE_NAME = "dispatch";

export type DispatchQueue = {
  enqueue: (orderId: string, delayMs?: number) => Promise<void>;
  close: () => Promise<void>;
};

export function startDispatch(db: Db, redis: Redis, redisUrl: string): DispatchQueue {
  // BullMQ needs its own connections, separate from the app's Redis client.
  const queueConnection = new RedisClient(redisUrl, { maxRetriesPerRequest: null });
  const workerConnection = new RedisClient(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue(QUEUE_NAME, { connection: queueConnection });

  const dispatch: DispatchQueue = {
    async enqueue(orderId, delayMs = 0) {
      await ready;
      await queue.add(
        "offer",
        { orderId },
        { delay: delayMs, removeOnComplete: true, removeOnFail: 50 },
      );
    },
    async close() {
      clearInterval(sweeper);
      await worker.close();
      await queue.close();
      queueConnection.disconnect();
      workerConnection.disconnect();
    },
  };

  const worker = new Worker(
    QUEUE_NAME,
    async (job) => {
      const orderId = job.data.orderId as string;
      const result = await offerReadyOrder(db, redis, orderId);
      if (result === "offered") await dispatch.enqueue(orderId, OFFER_SECONDS * 1000);
      if (result === "waiting") await dispatch.enqueue(orderId, RETRY_SECONDS * 1000);
    },
    { connection: workerConnection },
  );
  const ready = worker.waitUntilReady();

  // Recovers READY orders whose job was lost, including after a restart.
  const recover = () => {
    void readyOrdersWithoutRider(db)
      .then((ids) => Promise.all(ids.map((id) => dispatch.enqueue(id))))
      .catch(() => undefined);
  };
  const sweeper = setInterval(recover, RETRY_SECONDS * 1000);
  void ready.then(recover);

  return dispatch;
}
