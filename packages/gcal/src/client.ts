// Клиент Google OAuth и Calendar API на fetch (без googleapis: из него нужно 10 запросов).
import type { GoogleEventLite } from '@standup/domain';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/calendar/v3';

/** Права: события во всех календарях, список календарей, свой отдельный календарь, e-mail. */
export const GOOGLE_SCOPES = {
  events: 'https://www.googleapis.com/auth/calendar.events',
  calendarList: 'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  appCreated: 'https://www.googleapis.com/auth/calendar.app.created',
} as const;
const REQUESTED = ['openid', 'email', ...Object.values(GOOGLE_SCOPES)];

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** Ответ Google с ошибкой. status 401/403 по токену — доступ отозван. */
export class GoogleApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }
}

/** Refresh-токен больше не действует (человек отозвал доступ в аккаунте Google). */
export class GoogleAccessRevoked extends Error {
  constructor() {
    super('Доступ к Google Календарю отозван');
    this.name = 'GoogleAccessRevoked';
  }
}

export interface GoogleTokens {
  accessToken: string;
  expiresAt: Date;
  refreshToken: string | null;
  scopes: string[];
  email: string | null;
}

export interface GoogleCalendarListEntry {
  id: string;
  summary: string;
  primary?: boolean;
  accessRole: 'owner' | 'writer' | 'reader' | 'freeBusyReader';
  selected?: boolean;
}

export interface GoogleEventBody {
  summary: string;
  description: string;
  location?: string;
  start: { dateTime: string };
  end: { dateTime: string };
  extendedProperties: { private: Record<string, string> };
}

type Fetch = typeof fetch;

export class GoogleClient {
  constructor(
    private readonly config: GoogleOAuthConfig,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  /** Ссылка на окно Google «Выберите аккаунт → Разрешить». */
  authUrl(state: string): string {
    const q = new URLSearchParams({
      client_id: this.config.clientId,
      redirect_uri: this.config.redirectUri,
      response_type: 'code',
      scope: REQUESTED.join(' '),
      // offline + consent: Google выдаёт refresh-токен и при повторном подключении.
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    });
    return `${AUTH_URL}?${q}`;
  }

  exchangeCode(code: string): Promise<GoogleTokens> {
    return this.token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.config.redirectUri,
    });
  }

  refresh(refreshToken: string): Promise<GoogleTokens> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  /** Отзыв доступа; ошибки не важны — токен мог уже быть отозван. */
  async revoke(token: string): Promise<void> {
    await this.fetchImpl(REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
    }).catch(() => undefined);
  }

  async listCalendars(access: string): Promise<GoogleCalendarListEntry[]> {
    const items: GoogleCalendarListEntry[] = [];
    let pageToken: string | undefined;
    do {
      const q = new URLSearchParams({ maxResults: '250', showHidden: 'false' });
      if (pageToken) q.set('pageToken', pageToken);
      const res = await this.api<{ items?: GoogleCalendarListEntry[]; nextPageToken?: string }>(
        access,
        'GET',
        `/users/me/calendarList?${q}`,
      );
      items.push(...(res.items ?? []));
      pageToken = res.nextPageToken;
    } while (pageToken);
    return items;
  }

  async createCalendar(access: string, summary: string, timeZone: string): Promise<string> {
    const res = await this.api<{ id: string }>(access, 'POST', '/calendars', {
      summary,
      timeZone,
    });
    return res.id;
  }

  async deleteCalendar(access: string, calendarId: string): Promise<void> {
    await this.api(access, 'DELETE', `/calendars/${enc(calendarId)}`, undefined, [404, 410]);
  }

  async insertEvent(access: string, calendarId: string, body: GoogleEventBody): Promise<string> {
    const res = await this.api<{ id: string }>(
      access,
      'POST',
      `/calendars/${enc(calendarId)}/events`,
      body,
    );
    return res.id;
  }

  /** false — события больше нет (удалили в Google), его надо создать заново. */
  async updateEvent(
    access: string,
    calendarId: string,
    eventId: string,
    body: GoogleEventBody,
  ): Promise<boolean> {
    try {
      // status: confirmed — вернуть событие, если человек удалил его в Google (оно в корзине).
      await this.api(access, 'PUT', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, {
        ...body,
        status: 'confirmed',
      });
      return true;
    } catch (err) {
      if (err instanceof GoogleApiError && (err.status === 404 || err.status === 410)) {
        return false;
      }
      throw err;
    }
  }

  async deleteEvent(access: string, calendarId: string, eventId: string): Promise<void> {
    await this.api(
      access,
      'DELETE',
      `/calendars/${enc(calendarId)}/events/${enc(eventId)}`,
      undefined,
      [404, 410],
    );
  }

  /** События календаря в окне (повторяющиеся развёрнуты в отдельные). */
  async listEvents(
    access: string,
    calendarId: string,
    from: Date,
    to: Date,
  ): Promise<GoogleEventLite[]> {
    const items: GoogleEventLite[] = [];
    let pageToken: string | undefined;
    do {
      const q = new URLSearchParams({
        timeMin: from.toISOString(),
        timeMax: to.toISOString(),
        singleEvents: 'true',
        maxResults: '2500',
        fields:
          'nextPageToken,items(status,transparency,start,end,attendees(self,responseStatus),extendedProperties)',
      });
      if (pageToken) q.set('pageToken', pageToken);
      const res = await this.api<{ items?: GoogleEventLite[]; nextPageToken?: string }>(
        access,
        'GET',
        `/calendars/${enc(calendarId)}/events?${q}`,
      );
      items.push(...(res.items ?? []));
      pageToken = res.nextPageToken;
    } while (pageToken);
    return items;
  }

  private async token(params: Record<string, string>): Promise<GoogleTokens> {
    const res = await this.fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        ...params,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      if (json.error === 'invalid_grant') throw new GoogleAccessRevoked();
      throw new GoogleApiError(res.status, String(json.error ?? 'token'), 'Google: ошибка токена');
    }
    return {
      accessToken: String(json.access_token),
      expiresAt: new Date(Date.now() + Number(json.expires_in ?? 3600) * 1000),
      refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : null,
      scopes: typeof json.scope === 'string' ? json.scope.split(' ') : [],
      email: typeof json.id_token === 'string' ? idTokenEmail(json.id_token) : null,
    };
  }

  private async api<T = unknown>(
    access: string,
    method: string,
    path: string,
    body?: unknown,
    okStatuses: number[] = [],
  ): Promise<T> {
    const res = await this.fetchImpl(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${access}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (okStatuses.includes(res.status)) return undefined as T;
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as {
        error?: { message?: string; errors?: { reason?: string }[] };
      };
      throw new GoogleApiError(
        res.status,
        json.error?.errors?.[0]?.reason ?? '',
        `Google ${method} ${path.split('?')[0]}: ${res.status} ${json.error?.message ?? ''}`.trim(),
      );
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
}

const enc = encodeURIComponent;

/**
 * E-mail из id_token. Подпись не проверяем: токен получен напрямую от Google по TLS
 * в ответ на наш запрос с client_secret, а не пришёл от пользователя.
 */
function idTokenEmail(idToken: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString());
    return typeof payload.email === 'string' ? payload.email : null;
  } catch {
    return null;
  }
}
