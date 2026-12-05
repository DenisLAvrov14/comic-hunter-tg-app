import {
  deleteGoogleEventRow,
  deleteGoogleLink,
  findGoogleLink,
  findUserById,
  listGoogleEventRows,
  putGoogleEventRow,
  putGoogleLink,
  replaceExternalBusy,
  tryLockGoogleSync,
  unlockGoogleSync,
  updateGoogleLink,
  type Db,
  type GoogleCalendarLink,
} from '@standup/db';
import {
  calendarItemHash,
  extractBusyIntervals,
  planCalendarSync,
  type SyncedRow,
} from '@standup/domain';
import { ru } from '@standup/shared';
import { GOOGLE_SCOPES, GoogleAccessRevoked, GoogleApiError, type GoogleClient } from './client';
import type { TokenCipher } from './crypto';
import { desiredCalendarItems, toGoogleEvent } from './items';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Записанное раньше этого — история, его не трогаем. */
const HISTORY_MS = DAY;
/** Как часто перечитывать занятость из Google. */
export const BUSY_REFRESH_MS = 10 * MINUTE;
/** На сколько вперёд читать занятость. */
const BUSY_AHEAD_MS = 120 * DAY;
/** Аренда синхронизации одного человека (с запасом на медленный Google). */
const LOCK_MS = 5 * MINUTE;

/** Особое значение «куда записывать»: отдельный календарь Stand Up Calendar. */
export const OWN_CALENDAR = 'own';

export interface CalendarChoice {
  id: string;
  name: string;
  primary: boolean;
  own: boolean;
}

export interface SyncLogger {
  warn: (obj: object, msg: string) => void;
}

export class GoogleCalendarSync {
  private readonly access = new Map<string, { token: string; expiresAt: number }>();

  constructor(
    private readonly db: Db,
    private readonly client: GoogleClient,
    private readonly cipher: TokenCipher,
    private readonly log?: SyncLogger,
  ) {}

  // --- Подключение ---

  /**
   * Код из окна Google → подключение. Новый аккаунт без выбора календаря — сразу заводим
   * отдельный «Stand Up Calendar» (если человек разрешил), иначе пишем в основной.
   */
  async connect(userId: string, code: string): Promise<GoogleCalendarLink> {
    const tokens = await this.client.exchangeCode(code);
    if (!tokens.refreshToken) throw new Error('Google не выдал refresh-токен');
    if (!tokens.scopes.includes(GOOGLE_SCOPES.events)) throw new MissingEventsScope();
    const link = await putGoogleLink(this.db, {
      userId,
      googleEmail: tokens.email ?? '',
      refreshTokenEnc: this.cipher.encrypt(tokens.refreshToken),
      scopes: tokens.scopes.join(' '),
    });
    this.access.set(userId, { token: tokens.accessToken, expiresAt: tokens.expiresAt.getTime() });
    if (link.targetCalendarId) return link;
    const own = tokens.scopes.includes(GOOGLE_SCOPES.appCreated);
    return this.setTarget(userId, own ? OWN_CALENDAR : 'primary');
  }

  /**
   * Отключение: убрать наши записи из Google (отдельный календарь — целиком), отозвать доступ
   * и забыть подключение. Ошибки Google не мешают отключиться.
   */
  async disconnect(userId: string): Promise<void> {
    const link = await findGoogleLink(this.db, userId);
    if (!link) return;
    if (link.status === 'active') {
      try {
        const token = await this.token(link);
        if (link.ownCalendarId) await this.client.deleteCalendar(token, link.ownCalendarId);
        for (const row of await listGoogleEventRows(this.db, userId)) {
          if (row.calendarId === link.ownCalendarId) continue;
          await this.client.deleteEvent(token, row.calendarId, row.googleEventId);
        }
      } catch (err) {
        this.log?.warn({ err: errText(err), userId }, 'google: cleanup on disconnect failed');
      }
      await this.client.revoke(this.cipher.decrypt(link.refreshTokenEnc));
    }
    this.access.delete(userId);
    await deleteGoogleLink(this.db, userId);
  }

  // --- Куда записывать ---

  /** Календари, в которые можно записывать, и отдельный Stand Up Calendar. */
  async calendars(userId: string): Promise<CalendarChoice[]> {
    const link = await this.activeLink(userId);
    const list = await this.client.listCalendars(await this.token(link));
    const writable = list.filter((c) => c.accessRole === 'owner' || c.accessRole === 'writer');
    const choices: CalendarChoice[] = writable
      .filter((c) => c.id !== link.ownCalendarId)
      .map((c) => ({
        id: c.primary ? 'primary' : c.id,
        name: c.summary,
        primary: !!c.primary,
        own: false,
      }))
      .sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name, 'ru'));
    if (link.scopes.includes(GOOGLE_SCOPES.appCreated)) {
      choices.unshift({ id: OWN_CALENDAR, name: ru.google.ownCalendar, primary: false, own: true });
    }
    return choices;
  }

  /** Выбор календаря. Записи переедут при ближайшей синхронизации (её запускает вызывающий). */
  async setTarget(userId: string, choice: string): Promise<GoogleCalendarLink> {
    const link = await this.activeLink(userId);
    const token = await this.token(link);
    let targetId = choice;
    let name: string;
    let ownId = link.ownCalendarId;
    if (choice === OWN_CALENDAR) {
      if (!link.scopes.includes(GOOGLE_SCOPES.appCreated)) throw new UnknownCalendar();
      const list = await this.client.listCalendars(token);
      if (!ownId || !list.some((c) => c.id === ownId)) {
        const user = await findUserById(this.db, userId);
        ownId = await this.client.createCalendar(
          token,
          ru.google.ownCalendar,
          user?.timezone ?? 'Europe/Moscow',
        );
      }
      targetId = ownId;
      name = ru.google.ownCalendar;
    } else {
      const list = await this.client.listCalendars(token);
      const found = list.find(
        (c) =>
          (choice === 'primary' ? c.primary : c.id === choice) &&
          (c.accessRole === 'owner' || c.accessRole === 'writer'),
      );
      if (!found) throw new UnknownCalendar();
      name = found.summary;
    }
    return (await updateGoogleLink(this.db, userId, {
      targetCalendarId: targetId,
      targetCalendarName: name,
      ownCalendarId: ownId,
      syncedAt: null,
      lastError: null,
    }))!;
  }

  // --- Синхронизация ---

  /**
   * Один проход для пользователя: записать изменения в Google и, если пора, перечитать
   * занятость. В Google идём, только если есть что менять. Ошибки — в last_error, не наружу.
   */
  async syncUser(
    userId: string,
    opts: {
      now?: Date;
      /** Ждать, если синхронизация уже идёт (запрос из приложения). */ waitMs?: number;
    } = {},
  ): Promise<void> {
    const deadline = Date.now() + (opts.waitMs ?? 0);
    while (!(await tryLockGoogleSync(this.db, userId, new Date(Date.now() + LOCK_MS)))) {
      if (Date.now() >= deadline) return;
      await new Promise((r) => setTimeout(r, 200));
    }
    const now = opts.now ?? new Date();
    try {
      await this.syncLocked(userId, now);
    } finally {
      await unlockGoogleSync(this.db, userId);
    }
  }

  private async syncLocked(userId: string, now: Date): Promise<void> {
    const link = await findGoogleLink(this.db, userId);
    if (!link || link.status !== 'active') return;
    try {
      await this.push(link, now);
      if (
        link.readBusy &&
        (!link.busySyncedAt || now.getTime() - link.busySyncedAt.getTime() >= BUSY_REFRESH_MS)
      ) {
        await this.pullBusy(link, now);
      }
      if (link.lastError) await updateGoogleLink(this.db, userId, { lastError: null });
    } catch (err) {
      if (err instanceof GoogleAccessRevoked) {
        this.access.delete(userId);
        await updateGoogleLink(this.db, userId, { status: 'revoked', lastError: err.message });
        await replaceExternalBusy(this.db, userId, []);
        return;
      }
      this.log?.warn({ err: errText(err), userId }, 'google: sync failed');
      await updateGoogleLink(this.db, userId, { syncedAt: now, lastError: errText(err) });
    }
  }

  private async push(link: GoogleCalendarLink, now: Date): Promise<void> {
    const target = link.targetCalendarId;
    if (!target) return;
    const horizon = new Date(now.getTime() - HISTORY_MS);
    const [desired, rows] = await Promise.all([
      desiredCalendarItems(this.db, link.userId, horizon),
      listGoogleEventRows(this.db, link.userId),
    ]);
    const synced: SyncedRow[] = rows.map((r) => ({
      key: r.itemKey,
      calendarId: r.calendarId,
      googleEventId: r.googleEventId,
      hash: r.contentHash,
      startsAt: r.startsAt,
    }));
    const plan = planCalendarSync({ desired, synced, targetCalendarId: target, horizon });
    const changes = plan.create.length + plan.update.length + plan.remove.length;
    if (changes > 0) {
      const token = await this.token(link);
      for (const row of plan.remove) {
        await this.client.deleteEvent(token, row.calendarId, row.googleEventId);
        await deleteGoogleEventRow(this.db, link.userId, row.key);
      }
      const save = (key: string, googleEventId: string, item: (typeof desired)[number]) =>
        putGoogleEventRow(this.db, {
          userId: link.userId,
          itemKey: key,
          calendarId: target,
          googleEventId,
          contentHash: calendarItemHash(item),
          startsAt: item.start,
        });
      for (const { item, row } of plan.update) {
        const ok = await this.client.updateEvent(
          token,
          target,
          row.googleEventId,
          toGoogleEvent(item),
        );
        const id = ok ? row.googleEventId : await this.insert(link, token, target, item);
        if (id) await save(item.key, id, item);
      }
      for (const item of plan.create) {
        const id = await this.insert(link, token, target, item);
        if (!id) return;
        await save(item.key, id, item);
      }
    }
    if (changes > 0 || !link.syncedAt) {
      await updateGoogleLink(this.db, link.userId, { syncedAt: now });
    }
  }

  /** null — календаря назначения больше нет (удалён в Google): ждём, пока выберут новый. */
  private async insert(
    link: GoogleCalendarLink,
    token: string,
    calendarId: string,
    item: Parameters<typeof toGoogleEvent>[0],
  ): Promise<string | null> {
    try {
      return await this.client.insertEvent(token, calendarId, toGoogleEvent(item));
    } catch (err) {
      if (err instanceof GoogleApiError && (err.status === 404 || err.status === 410)) {
        await updateGoogleLink(this.db, link.userId, {
          targetCalendarId: null,
          targetCalendarName: null,
          ownCalendarId: calendarId === link.ownCalendarId ? null : link.ownCalendarId,
          lastError: ru.google.targetGone,
        });
        for (const row of await listGoogleEventRows(this.db, link.userId)) {
          if (row.calendarId === calendarId) {
            await deleteGoogleEventRow(this.db, link.userId, row.itemKey);
          }
        }
        return null;
      }
      throw err;
    }
  }

  /** Занятость из своих календарей человека (кроме отдельного Stand Up Calendar). */
  private async pullBusy(link: GoogleCalendarLink, now: Date): Promise<void> {
    const token = await this.token(link);
    const calendars = (await this.client.listCalendars(token)).filter(
      (c) => c.accessRole === 'owner' && c.selected !== false && c.id !== link.ownCalendarId,
    );
    const to = new Date(now.getTime() + BUSY_AHEAD_MS);
    const events = [];
    for (const c of calendars) events.push(...(await this.client.listEvents(token, c.id, now, to)));
    await replaceExternalBusy(this.db, link.userId, extractBusyIntervals(events));
    await updateGoogleLink(this.db, link.userId, { busySyncedAt: now });
  }

  /** Выключили «учитывать занятость» — прочитанное забываем, включили — перечитаем. */
  async setReadBusy(userId: string, readBusy: boolean): Promise<void> {
    await updateGoogleLink(this.db, userId, { readBusy, busySyncedAt: null });
    if (!readBusy) await replaceExternalBusy(this.db, userId, []);
  }

  // --- Токены ---

  private async activeLink(userId: string): Promise<GoogleCalendarLink> {
    const link = await findGoogleLink(this.db, userId);
    if (!link || link.status !== 'active') throw new NotConnected();
    return link;
  }

  private async token(link: GoogleCalendarLink): Promise<string> {
    const cached = this.access.get(link.userId);
    if (cached && cached.expiresAt - Date.now() > MINUTE) return cached.token;
    const fresh = await this.client.refresh(this.cipher.decrypt(link.refreshTokenEnc));
    this.access.set(link.userId, {
      token: fresh.accessToken,
      expiresAt: fresh.expiresAt.getTime(),
    });
    return fresh.accessToken;
  }
}

export class NotConnected extends Error {
  constructor() {
    super('Google Календарь не подключён');
    this.name = 'NotConnected';
  }
}

export class UnknownCalendar extends Error {
  constructor() {
    super('Такого календаря нет или в него нельзя записывать');
    this.name = 'UnknownCalendar';
  }
}

export class MissingEventsScope extends Error {
  constructor() {
    super('Не выдано разрешение на события календаря');
    this.name = 'MissingEventsScope';
  }
}

/** Текст ошибки для лога и last_error — без токенов (их нет в сообщениях наших ошибок). */
function errText(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300);
}
