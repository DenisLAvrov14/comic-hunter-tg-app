import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { findGoogleLink, type Db } from '@standup/db';
import {
  GoogleAccessRevoked,
  MissingEventsScope,
  NotConnected,
  UnknownCalendar,
  type GoogleCalendarSync,
  type GoogleClient,
} from '@standup/gcal';
import {
  GoogleCalendarSettings,
  ru,
  type GoogleCalendarChoice,
  type GoogleCalendarStatus,
} from '@standup/shared';
import { ApiError } from '../errors';
import { buildGooglePage } from '../googlePage';

export interface GoogleDeps {
  db: Db;
  /** null — ключи Google не заданы, интеграция выключена. */
  google: { client: GoogleClient; sync: GoogleCalendarSync } | null;
  /** Секрет подписи state (отдельный от JWT: state не должен работать как вход в API). */
  stateSecret: string;
  links: { botUsername: string; miniAppShortName: string };
}

const STATE_TTL_MS = 30 * 60_000;
/** Сколько запрос из приложения ждёт, если синхронизация уже идёт (worker или окно Google). */
const SYNC_WAIT_MS = 15_000;

/** state для окна Google: кто подключает и до какого времени. Подпись HMAC с назначением. */
export function signGoogleState(secret: string, userId: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ sub: userId, exp: now + STATE_TTL_MS })).toString(
    'base64url',
  );
  return `${payload}.${stateMac(secret, payload)}`;
}

export function verifyGoogleState(secret: string, state: string, now = Date.now()): string | null {
  const [payload, mac] = state.split('.');
  if (!payload || !mac) return null;
  const expected = Buffer.from(stateMac(secret, payload));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const { sub, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
      sub?: unknown;
      exp?: unknown;
    };
    return typeof sub === 'string' && typeof exp === 'number' && exp > now ? sub : null;
  } catch {
    return null;
  }
}

function stateMac(secret: string, payload: string) {
  return createHmac('sha256', `google-oauth-state:${secret}`).update(payload).digest('base64url');
}

/** Ошибки синхронизации → ответы API. */
function toApiError(err: unknown): never {
  if (err instanceof NotConnected || err instanceof GoogleAccessRevoked) {
    throw new ApiError('VALIDATION', ru.app.google.revoked);
  }
  if (err instanceof UnknownCalendar) {
    throw new ApiError('VALIDATION', err.message, { field: 'targetCalendarId' });
  }
  throw err;
}

/** Настройки Google Календаря в приложении (под авторизацией). */
export const googleRoutes: FastifyPluginAsync<GoogleDeps> = async (
  app,
  { db, google, stateSecret },
) => {
  app.addHook('onRequest', app.authenticate);

  async function status(userId: string): Promise<GoogleCalendarStatus> {
    const link = google ? await findGoogleLink(db, userId) : undefined;
    const active = link?.status === 'active';
    return {
      enabled: !!google,
      connected: !!link,
      status: link?.status ?? null,
      email: link?.googleEmail || null,
      targetCalendarId: active
        ? link.targetCalendarId === link.ownCalendarId && link.ownCalendarId
          ? 'own'
          : link.targetCalendarId
        : null,
      targetCalendarName: active ? link.targetCalendarName : null,
      readBusy: link?.readBusy ?? true,
      syncedAt: link?.syncedAt?.toISOString() ?? null,
      lastError: link?.lastError ?? null,
      connectUrl:
        google && !active ? google.client.authUrl(signGoogleState(stateSecret, userId)) : null,
    };
  }

  app.get('/me/google', (req) => status(req.user.sub));

  app.get('/me/google/calendars', async (req): Promise<GoogleCalendarChoice[]> => {
    if (!google) throw new ApiError('NOT_FOUND');
    return google.sync.calendars(req.user.sub).catch(toApiError);
  });

  app.put('/me/google', async (req): Promise<GoogleCalendarStatus> => {
    if (!google) throw new ApiError('NOT_FOUND');
    const body = GoogleCalendarSettings.parse(req.body);
    const userId = req.user.sub;
    try {
      if (body.targetCalendarId) await google.sync.setTarget(userId, body.targetCalendarId);
      if (body.readBusy !== undefined) await google.sync.setReadBusy(userId, body.readBusy);
    } catch (err) {
      toApiError(err);
    }
    // Записи переезжают и занятость перечитывается сразу, не дожидаясь worker.
    await google.sync.syncUser(userId, { waitMs: SYNC_WAIT_MS });
    return status(userId);
  });

  app.delete('/me/google', async (req): Promise<GoogleCalendarStatus> => {
    if (google) await google.sync.disconnect(req.user.sub);
    return status(req.user.sub);
  });
};

const CallbackQuery = z.object({
  code: z.string().max(2000).optional(),
  state: z.string().max(1000).optional(),
  error: z.string().max(200).optional(),
});

/**
 * Возврат из окна Google (без авторизации: открывается во внешнем браузере).
 * Кто подключает — из подписанного state.
 */
export const googleCallbackRoutes: FastifyPluginAsync<GoogleDeps> = async (
  app,
  { google, stateSecret, links },
) => {
  const back =
    links.botUsername && links.miniAppShortName
      ? `https://t.me/${links.botUsername}/${links.miniAppShortName}`
      : null;

  app.get(
    '/google/callback',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const p = ru.google.page;
      const page = (ok: boolean, text: string) =>
        reply
          .header('content-type', 'text/html; charset=utf-8')
          .header('cache-control', 'no-store')
          .header('referrer-policy', 'no-referrer')
          .send(buildGooglePage({ title: ok ? p.okTitle : p.failTitle, text, back, ok }));

      if (!google) return page(false, p.error);
      const q = CallbackQuery.parse(req.query);
      if (q.error) return page(false, q.error === 'access_denied' ? p.denied : p.error);
      const userId = q.state ? verifyGoogleState(stateSecret, q.state) : null;
      if (!userId || !q.code) return page(false, p.expired);
      try {
        await google.sync.connect(userId, q.code);
      } catch (err) {
        if (err instanceof MissingEventsScope) return page(false, p.noEvents);
        req.log.warn({ err: err instanceof Error ? err.message : err }, 'google connect failed');
        return page(false, p.error);
      }
      // Первая запись — сразу, чтобы календарь наполнился, пока человек возвращается в Telegram.
      void google.sync.syncUser(userId);
      return page(true, p.okText);
    },
  );
};
