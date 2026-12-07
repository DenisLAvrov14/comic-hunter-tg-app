import { z } from 'zod';

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  BOT_TOKEN: z.string().default(''),
  BOT_USERNAME: z
    .string()
    .default('')
    .transform((v) => v.replace(/^@/, '')),
  MINIAPP_SHORT_NAME: z.string().default(''),
  LOG_LEVEL: z.string().default('info'),
  /** Период планировщика: мгновенные уведомления (приглашения, отказы) уходят за секунды. */
  SCHEDULER_TICK_MS: z.coerce.number().int().min(1000).default(3_000),
  // Google Календарь (те же значения, что у API). Не заданы — синхронизации нет.
  PUBLIC_BASE_URL: z.string().default('http://localhost:8080'),
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),
  GOOGLE_TOKEN_KEY: z.string().default(''),
  /** Как часто проверять, что записать в Google Календари. */
  GOOGLE_SYNC_TICK_MS: z.coerce.number().int().min(5000).default(60_000),
});

export type WorkerConfig = z.infer<typeof EnvSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Некорректная конфигурация worker:\n${issues.join('\n')}`);
  }
  return parsed.data;
}
