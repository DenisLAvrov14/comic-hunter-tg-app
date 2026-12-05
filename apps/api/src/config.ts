import { z } from 'zod';
import { parseAdminTelegramIds } from '@standup/domain';
import type { S3Config } from './storage';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().default(3000),
  API_HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1),
  BOT_TOKEN: z.string().default(''),
  BOT_USERNAME: z.string().default(''),
  MINIAPP_SHORT_NAME: z.string().default(''),
  // Общий секрет бота и API для действий из кнопок в сообщениях.
  INTERNAL_TOKEN: z.string().default(''),
  // Публичный адрес (ссылки на ICS-подписку).
  PUBLIC_BASE_URL: z.string().default('http://localhost:8080'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET должен быть не короче 32 символов'),
  DEV_AUTH: bool,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  S3_ENDPOINT: z.string().default('http://localhost:9000'),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('standup'),
  S3_ACCESS_KEY: z.string().default('minioadmin'),
  S3_SECRET_KEY: z.string().default('minioadmin'),
  S3_PUBLIC_URL: z.string().default('/media'),
  S3_CREATE_BUCKET: bool,
  // Telegram ID первых админов через запятую; остальных они назначают в приложении.
  ADMIN_TELEGRAM_IDS: z.string().default(''),
  // Google Календарь: ключи OAuth-клиента и секрет для шифрования refresh-токенов.
  // Не заданы — интеграция выключена, в приложении её не видно.
  GOOGLE_CLIENT_ID: z.string().default(''),
  GOOGLE_CLIENT_SECRET: z.string().default(''),
  GOOGLE_TOKEN_KEY: z.string().default(''),
});

export type Config = {
  env: 'development' | 'test' | 'production';
  port: number;
  host: string;
  databaseUrl: string;
  botToken: string;
  botUsername: string;
  miniAppShortName: string;
  internalToken: string;
  publicBaseUrl: string;
  jwtSecret: string;
  devAuth: boolean;
  logLevel: string;
  initDataMaxAgeSeconds: number;
  adminTelegramIds: number[];
  s3: S3Config & { createBucket: boolean };
  google: GoogleConfig | null;
};

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  /** Секрет шифрования refresh-токенов (от 32 символов). */
  tokenKey: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Некорректная конфигурация API:\n${issues.join('\n')}`);
  }
  const e = parsed.data;
  if (e.NODE_ENV === 'production' && e.DEV_AUTH) {
    throw new Error('DEV_AUTH=true запрещён в production');
  }
  if (!e.DEV_AUTH && !e.BOT_TOKEN) {
    throw new Error('BOT_TOKEN обязателен (без него нельзя проверить initData)');
  }
  const googleSet = [e.GOOGLE_CLIENT_ID, e.GOOGLE_CLIENT_SECRET, e.GOOGLE_TOKEN_KEY].filter(
    Boolean,
  );
  if (googleSet.length > 0 && googleSet.length < 3) {
    throw new Error(
      'Google Календарь: задайте все три GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_TOKEN_KEY',
    );
  }
  if (e.GOOGLE_TOKEN_KEY && e.GOOGLE_TOKEN_KEY.length < 32) {
    throw new Error('GOOGLE_TOKEN_KEY должен быть не короче 32 символов');
  }
  return {
    env: e.NODE_ENV,
    port: e.API_PORT,
    host: e.API_HOST,
    databaseUrl: e.DATABASE_URL,
    botToken: e.BOT_TOKEN,
    botUsername: e.BOT_USERNAME.replace(/^@/, ''),
    miniAppShortName: e.MINIAPP_SHORT_NAME,
    internalToken: e.INTERNAL_TOKEN,
    publicBaseUrl: e.PUBLIC_BASE_URL,
    jwtSecret: e.JWT_SECRET,
    devAuth: e.DEV_AUTH,
    logLevel: e.LOG_LEVEL,
    initDataMaxAgeSeconds: 24 * 60 * 60,
    adminTelegramIds: parseAdminTelegramIds(e.ADMIN_TELEGRAM_IDS),
    s3: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      bucket: e.S3_BUCKET,
      accessKey: e.S3_ACCESS_KEY,
      secretKey: e.S3_SECRET_KEY,
      publicUrl: e.S3_PUBLIC_URL,
      createBucket: e.S3_CREATE_BUCKET,
    },
    google:
      googleSet.length === 3
        ? {
            clientId: e.GOOGLE_CLIENT_ID,
            clientSecret: e.GOOGLE_CLIENT_SECRET,
            tokenKey: e.GOOGLE_TOKEN_KEY,
          }
        : null,
  };
}
