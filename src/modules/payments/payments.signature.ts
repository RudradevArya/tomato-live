import { createHmac, timingSafeEqual } from "node:crypto";

const MAX_AGE_SECONDS = 5 * 60;

export function signWebhook(secret: string, timestamp: number, rawBody: string): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

function parseSignature(header: string): { timestamp: number; digest: string } | null {
  const parts = Object.fromEntries(
    header.split(",").map((part) => {
      const [key, ...rest] = part.trim().split("=");
      return [key, rest.join("=")];
    }),
  );
  const timestamp = Number(parts.t);
  if (!Number.isInteger(timestamp) || !parts.v1) return null;
  return { timestamp, digest: parts.v1 };
}

/** Checks the signature against the raw body, and rejects old timestamps. */
export function verifyWebhookSignature(
  secret: string,
  header: string | undefined,
  rawBody: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!header) return false;
  const parsed = parseSignature(header);
  if (!parsed) return false;
  if (Math.abs(nowSeconds - parsed.timestamp) > MAX_AGE_SECONDS) return false;

  const expected = createHmac("sha256", secret).update(`${parsed.timestamp}.${rawBody}`).digest();
  const actual = Buffer.from(parsed.digest, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
