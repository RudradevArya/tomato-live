import { z } from "zod";

const configSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  JWT_SECRET: z.string().min(32),
  WEBHOOK_SECRET: z.string().min(1),
  EVAL_MODE: z
    .string()
    .default("false")
    .transform((value) => value === "true"),
  // Any OpenAI-compatible provider works. Leave the key empty to answer from order data only.
  LLM_API_KEY: z.string().optional().default(""),
  LLM_BASE_URL: z.url().default("https://api.openai.com/v1"),
  LLM_MODEL: z.string().min(1).default("gpt-4o-mini"),
  LLM_MAX_TOKENS: z.coerce.number().int().min(16).max(200).default(80),
  SUPPORT_ASKS_PER_HOUR: z.coerce.number().int().min(1).max(100).default(20),
  // High enough that 100 riders pinging every 5 seconds do not get blocked.
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(600),
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
