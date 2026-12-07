import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, schema } from '@standup/db';
import { localToUtc } from '@standup/domain';
import {
  TEST_DATABASE_URL,
  login,
  approveVenue,
  setupTestApp,
  telegramIdBase,
  type TestClient,
} from './test-helpers';

/** Поддельный Google: OAuth, календари и события в памяти. */
class FakeGoogle {
  calendars = new Map<string, { summary: string; primary?: boolean; accessRole: string }>([
    ['me@example.com', { summary: 'me@example.com', primary: true, accessRole: 'owner' }],
    ['work', { summary: 'Работа', accessRole: 'owner' }],
    ['shared-ro', { summary: 'Чужой', accessRole: 'reader' }],
  ]);
  /** Наши записи: календарь → id → тело. */
  events = new Map<string, Map<string, Record<string, unknown>>>();
  /** Личные дела человека в основном календаре (их читаем как занятость). */
  personal: object[] = [];
  revoked: string[] = [];
  refreshFails = false;
  scopes = [
    'openid',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
    'https://www.googleapis.com/auth/calendar.app.created',
  ];
  private seq = 0;

  ours(calendarId: string) {
    return [...(this.events.get(calendarId)?.values() ?? [])];
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const json = (status: number, body: unknown) =>
      new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    if (url.host === 'oauth2.googleapis.com' && url.pathname === '/token') {
      const form = new URLSearchParams(String(init?.body));
      if (form.get('grant_type') === 'refresh_token' && this.refreshFails) {
        return json(400, { error: 'invalid_grant' });
      }
      const idToken = `x.${Buffer.from(JSON.stringify({ email: 'me@example.com' })).toString('base64url')}.y`;
      return json(200, {
        access_token: `at-${++this.seq}`,
        // Короче минуты: сервис обновляет токен перед каждым обращением — так виден отзыв.
        expires_in: 30,
        refresh_token: form.get('grant_type') === 'authorization_code' ? 'rt-secret' : undefined,
        scope: this.scopes.join(' '),
        id_token: idToken,
      });
    }
    if (url.pathname === '/revoke') {
      this.revoked.push(new URLSearchParams(String(init?.body)).get('token') ?? '');
      return json(200, {});
    }
    const path = decodeURIComponent(url.pathname.replace('/calendar/v3', ''));
    if (path === '/users/me/calendarList') {
      return json(200, {
        items: [...this.calendars].map(([id, c]) => ({ id, ...c })),
      });
    }
    if (path === '/calendars' && method === 'POST') {
      const id = `own-${++this.seq}`;
      const body = JSON.parse(String(init?.body));
      this.calendars.set(id, { summary: body.summary, accessRole: 'owner' });
      return json(200, { id });
    }
    const cal = /^\/calendars\/([^/]+)$/.exec(path);
    if (cal && method === 'DELETE') {
      this.calendars.delete(cal[1]!);
      this.events.delete(cal[1]!);
      return json(204, undefined);
    }
    const evs = /^\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path);
    if (evs) {
      const id = evs[1] === 'primary' ? 'me@example.com' : evs[1]!;
      if (!this.calendars.has(id)) return json(404, { error: { message: 'Not Found' } });
      const store = this.events.get(id) ?? new Map();
      this.events.set(id, store);
      if (method === 'GET' && !evs[2]) {
        return json(200, {
          items: [...store.values(), ...(id === 'me@example.com' ? this.personal : [])],
        });
      }
      if (method === 'POST') {
        const eventId = `ev-${++this.seq}`;
        store.set(eventId, JSON.parse(String(init?.body)));
        return json(200, { id: eventId });
      }
      if (!store.has(evs[2]!)) return json(404, { error: { message: 'Not Found' } });
      if (method === 'PUT') {
        store.set(evs[2]!, JSON.parse(String(init?.body)));
        return json(200, { id: evs[2] });
      }
      if (method === 'DELETE') {
        store.delete(evs[2]!);
        return json(204, undefined);
      }
    }
    return json(500, { error: { message: `fake: ${method} ${path}` } });
  };
}

describe.skipIf(!TEST_DATABASE_URL)('Google Календарь (Postgres, поддельный Google)', () => {
  const google = new FakeGoogle();
  let ctx: Awaited<ReturnType<typeof setupTestApp>>;
  const base = telegramIdBase();
  const day = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
  let moscow = 0;
  let comedian: TestClient;
  let org: TestClient & { venue: string };

  const status = async () => (await comedian.call('GET', '/me/google')).json();
  const callback = (query: string) =>
    ctx.app.inject({ method: 'GET', url: `/api/v1/google/callback?${query}` });
  const ownCalendarId = () => [...google.calendars.keys()].find((id) => id.startsWith('own-'));

  beforeAll(async () => {
    ctx = await setupTestApp({ googleFetch: google.fetch });
    const probe = await login(ctx.app, base + 99, 'Проба');
    const cities = (await probe.call('GET', '/cities')).json() as { id: number; name: string }[];
    moscow = cities.find((c) => c.name === 'Москва')!.id;

    comedian = await login(ctx.app, base + 1, 'Комик');
    await comedian.call('PUT', '/me/roles', { roles: ['comedian'] });
    await comedian.call('PUT', '/me/comedian-profile', {
      stageName: `Комик ${base}`,
      cityId: moscow,
      contact: '@x',
    });
    const o = await login(ctx.app, base + 2, 'Орг');
    await o.call('PUT', '/me/roles', { roles: ['organizer'] });
    await o.call('PUT', '/me/organizer-profile', { displayName: `Орг ${base}`, cityId: moscow });
    const venue = (
      await o.call('POST', '/venues', {
        kind: 'club',
        capacity: 50,
        name: `Зал ${base}`,
        address: 'ул. 1',
        cityId: moscow,
      })
    ).json().id as string;
    await approveVenue(ctx.db, venue);
    org = { ...o, venue };
    await comedian.call('PUT', `/me/auto-accept-rules/${org.userId}`, {});
  });

  afterAll(async () => {
    await ctx?.close();
  });

  async function invite(time: string) {
    const eventId = (
      await org.call('POST', '/events', {
        venueId: org.venue,
        title: `Шоу ${time}`,
        format: 'open_mic',
        startsAtLocal: `${day}T${time}`,
        slotsCount: 3,
        setMinutes: 10,
      })
    ).json().id as string;
    const res = (
      await org.call('POST', `/events/${eventId}/invitations`, { comedianIds: [comedian.userId] })
    ).json() as { autoAccepted: string[] };
    return { eventId, accepted: res.autoAccepted.includes(comedian.userId) };
  }

  it('без подключения: есть ссылка на окно Google, state не работает как вход в API', async () => {
    const s = await status();
    expect(s).toMatchObject({ enabled: true, connected: false });
    const url = new URL(s.connectUrl);
    expect(url.host).toBe('accounts.google.com');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://example.test/api/v1/google/callback',
    );
    const state = url.searchParams.get('state')!;
    const asJwt = await ctx.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      headers: { authorization: `Bearer ${state}` },
    });
    expect(asJwt.statusCode).toBe(401);
  });

  it('чужой или испорченный state и отказ в Google — понятная страница, без подключения', async () => {
    const forged = await callback('code=abc&state=eyJzdWIiOiJ4In0.bad');
    expect(forged.statusCode).toBe(200);
    expect(forged.body).toContain('Ссылка устарела');
    const denied = await callback('error=access_denied&state=x');
    expect(denied.body).toContain('Вы не дали доступ');
    expect((await status()).connected).toBe(false);
  });

  it('подключение: отдельный календарь, выступления и занятость записываются, токен зашифрован', async () => {
    await comedian.call('POST', '/me/busy-slots', {
      kind: 'busy',
      startsAtLocal: `${day}T14:00`,
      endsAtLocal: `${day}T15:00`,
      title: 'Репетиция',
    });
    expect((await invite('20:00')).accepted).toBe(true);

    const state = new URL((await status()).connectUrl).searchParams.get('state')!;
    const res = await callback(`code=good&state=${encodeURIComponent(state)}`);
    expect(res.body).toContain('Google Календарь подключён');
    // Первая запись идёт в фоне — дожидаемся её явной синхронизацией.
    await comedian.call('PUT', '/me/google', {});

    const s = await status();
    expect(s).toMatchObject({
      connected: true,
      email: 'me@example.com',
      targetCalendarId: 'own',
      targetCalendarName: 'Stand Up Calendar',
      connectUrl: null,
    });
    const own = ownCalendarId()!;
    const summaries = google.ours(own).map((e) => e.summary);
    expect(summaries).toHaveLength(2);
    expect(summaries).toEqual(
      expect.arrayContaining([`🎤 Шоу 20:00 — Зал ${base}`, 'Занят: Репетиция']),
    );

    const [link] = await ctx.db
      .select()
      .from(schema.googleCalendarLinks)
      .where(eq(schema.googleCalendarLinks.userId, comedian.userId));
    expect(link!.refreshTokenEnc).not.toContain('rt-secret');
  });

  it('повторная синхронизация без изменений не трогает Google; изменение — обновляет', async () => {
    const own = ownCalendarId()!;
    const before = JSON.stringify(google.ours(own));
    await comedian.call('PUT', '/me/google', {});
    expect(JSON.stringify(google.ours(own))).toBe(before);

    const [slot] = await ctx.db
      .select()
      .from(schema.busySlots)
      .where(eq(schema.busySlots.userId, comedian.userId));
    await comedian.call('PUT', `/me/busy-slots/${slot!.id}`, {
      kind: 'busy',
      startsAtLocal: `${day}T14:00`,
      endsAtLocal: `${day}T16:00`,
      title: 'Репетиция долгая',
    });
    await comedian.call('PUT', '/me/google', {});
    expect(google.ours(own).map((e) => e.summary)).toContain('Занят: Репетиция долгая');
    expect(google.ours(own)).toHaveLength(2);
  });

  it('занятость из Google: видна в календаре и не даёт автопринять приглашение', async () => {
    const start = localToUtc(`${day}T11:00`, 'Europe/Moscow');
    google.personal = [
      {
        status: 'confirmed',
        start: { dateTime: start.toISOString() },
        end: { dateTime: new Date(start.getTime() + 2 * 3600_000).toISOString() },
      },
    ];
    await comedian.call('PUT', '/me/google', { readBusy: true });

    const from = localToUtc(`${day}T00:00`, 'Europe/Moscow').toISOString();
    const to = localToUtc(`${day}T23:59`, 'Europe/Moscow').toISOString();
    const cal = (
      await comedian.call(
        'GET',
        `/me/calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      )
    ).json() as { items: { type: string }[] };
    expect(cal.items.filter((i) => i.type === 'external')).toHaveLength(1);

    expect((await invite('12:00')).accepted).toBe(false);

    // Выключили — занятость из Google забыта, приглашение на то же время принимается.
    await comedian.call('PUT', '/me/google', { readBusy: false });
    expect((await invite('12:30')).accepted).toBe(true);
  });

  it('записываем только в свой календарь; удалённый в Google создаётся заново', async () => {
    expect((await comedian.call('GET', '/me/google/calendars')).statusCode).toBe(404);
    const other = await comedian.call('PUT', '/me/google', { targetCalendarId: 'work' });
    expect(other.statusCode).toBe(400);

    // Календарь удалили в Google: следующая запись не находит его.
    const own = ownCalendarId()!;
    google.calendars.delete(own);
    await comedian.call('POST', '/me/busy-slots', {
      kind: 'busy',
      startsAtLocal: `${day}T06:00`,
      endsAtLocal: `${day}T07:00`,
    });
    await comedian.call('PUT', '/me/google', {});
    expect(await status()).toMatchObject({ targetCalendarId: null, lastError: expect.any(String) });

    const back = (await comedian.call('PUT', '/me/google', { targetCalendarId: 'own' })).json();
    expect(back).toMatchObject({ targetCalendarId: 'own', lastError: null });
    const fresh = ownCalendarId()!;
    expect(fresh).not.toBe(own);
    expect(google.ours(fresh).length).toBeGreaterThanOrEqual(3);
    expect(google.ours('work')).toHaveLength(0);
  });

  it('отозванный в Google доступ — статус «переподключите», повторное подключение — в тот же календарь', async () => {
    google.refreshFails = true;
    await comedian.call('POST', '/me/busy-slots', {
      kind: 'busy',
      startsAtLocal: `${day}T08:00`,
      endsAtLocal: `${day}T09:00`,
    });
    await comedian.call('PUT', '/me/google', {});
    const s = await status();
    expect(s).toMatchObject({ connected: true, status: 'revoked', targetCalendarId: null });
    expect(s.connectUrl).toContain('accounts.google.com');

    google.refreshFails = false;
    const state = new URL(s.connectUrl).searchParams.get('state')!;
    await callback(`code=again&state=${encodeURIComponent(state)}`);
    await comedian.call('PUT', '/me/google', {});
    expect(await status()).toMatchObject({ status: 'active', targetCalendarId: 'own' });
    expect(google.ours(ownCalendarId()!).map((e) => e.summary)).toContain('Занят');
  });

  it('отключение: записи удалены из Google, доступ отозван', async () => {
    const res = (await comedian.call('DELETE', '/me/google')).json();
    expect(res).toMatchObject({ connected: false });
    expect(res.connectUrl).toContain('accounts.google.com');
    expect(ownCalendarId()).toBeUndefined();
    expect(google.revoked).toContain('rt-secret');
  });
});
