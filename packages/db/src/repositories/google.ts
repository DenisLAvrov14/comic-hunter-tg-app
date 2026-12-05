import { and, asc, eq, sql } from 'drizzle-orm';
import {
  externalBusy,
  googleCalendarEvents,
  googleCalendarLinks,
  type ExternalBusy,
  type GoogleCalendarEventRow,
  type GoogleCalendarLink,
} from '../schema';
import type { DbOrTx } from './events';

const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

// --- Подключение Google-аккаунта ---

export async function findGoogleLink(
  db: DbOrTx,
  userId: string,
): Promise<GoogleCalendarLink | undefined> {
  const [row] = await db
    .select()
    .from(googleCalendarLinks)
    .where(eq(googleCalendarLinks.userId, userId));
  return row;
}

/**
 * Сохраняет подключение. Тот же аккаунт — настройки (куда писать, занятость) остаются;
 * другой аккаунт — всё, что было записано в старый, забывается.
 */
export async function putGoogleLink(
  db: DbOrTx,
  v: { userId: string; googleEmail: string; refreshTokenEnc: string; scopes: string },
): Promise<GoogleCalendarLink> {
  const prev = await findGoogleLink(db, v.userId);
  const sameAccount = prev?.googleEmail === v.googleEmail;
  if (prev && !sameAccount) {
    await db.delete(googleCalendarEvents).where(eq(googleCalendarEvents.userId, v.userId));
    await db.delete(externalBusy).where(eq(externalBusy.userId, v.userId));
  }
  const fresh = {
    googleEmail: v.googleEmail,
    refreshTokenEnc: v.refreshTokenEnc,
    scopes: v.scopes,
    status: 'active' as const,
    syncedAt: null,
    busySyncedAt: null,
    lastError: null,
    updatedAt: sql`now()`,
    ...(sameAccount
      ? {}
      : { targetCalendarId: null, targetCalendarName: null, ownCalendarId: null }),
  };
  const [row] = await db
    .insert(googleCalendarLinks)
    .values({ userId: v.userId, ...fresh, updatedAt: undefined })
    .onConflictDoUpdate({ target: googleCalendarLinks.userId, set: fresh })
    .returning();
  return row!;
}

export async function updateGoogleLink(
  db: DbOrTx,
  userId: string,
  patch: Partial<
    Pick<
      GoogleCalendarLink,
      | 'status'
      | 'targetCalendarId'
      | 'targetCalendarName'
      | 'ownCalendarId'
      | 'readBusy'
      | 'syncedAt'
      | 'busySyncedAt'
      | 'lastError'
    >
  >,
): Promise<GoogleCalendarLink | undefined> {
  const [row] = await db
    .update(googleCalendarLinks)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(eq(googleCalendarLinks.userId, userId))
    .returning();
  return row;
}

/** Отключение: само подключение, записи о событиях и прочитанная занятость. */
export async function deleteGoogleLink(db: DbOrTx, userId: string): Promise<void> {
  await db.delete(googleCalendarEvents).where(eq(googleCalendarEvents.userId, userId));
  await db.delete(externalBusy).where(eq(externalBusy.userId, userId));
  await db.delete(googleCalendarLinks).where(eq(googleCalendarLinks.userId, userId));
}

/**
 * Взять аренду синхронизации до `until`. false — синхронизация уже идёт в другом месте.
 * Аренда, а не блокировка соединения: если процесс упал, она сама истечёт.
 */
export async function tryLockGoogleSync(db: DbOrTx, userId: string, until: Date): Promise<boolean> {
  const rows = await db
    .update(googleCalendarLinks)
    .set({ syncLockUntil: until })
    .where(
      and(
        eq(googleCalendarLinks.userId, userId),
        sql`(${googleCalendarLinks.syncLockUntil} is null or ${googleCalendarLinks.syncLockUntil} < now())`,
      ),
    )
    .returning({ userId: googleCalendarLinks.userId });
  return rows.length > 0;
}

export async function unlockGoogleSync(db: DbOrTx, userId: string): Promise<void> {
  await db
    .update(googleCalendarLinks)
    .set({ syncLockUntil: null })
    .where(eq(googleCalendarLinks.userId, userId));
}

export function listActiveGoogleLinks(db: DbOrTx): Promise<GoogleCalendarLink[]> {
  return db
    .select()
    .from(googleCalendarLinks)
    .where(eq(googleCalendarLinks.status, 'active'))
    .orderBy(asc(googleCalendarLinks.createdAt));
}

// --- Наши записи в Google ---

export function listGoogleEventRows(db: DbOrTx, userId: string): Promise<GoogleCalendarEventRow[]> {
  return db.select().from(googleCalendarEvents).where(eq(googleCalendarEvents.userId, userId));
}

export async function putGoogleEventRow(
  db: DbOrTx,
  v: Omit<GoogleCalendarEventRow, 'updatedAt'>,
): Promise<void> {
  await db
    .insert(googleCalendarEvents)
    .values(v)
    .onConflictDoUpdate({
      target: [googleCalendarEvents.userId, googleCalendarEvents.itemKey],
      set: {
        calendarId: v.calendarId,
        googleEventId: v.googleEventId,
        contentHash: v.contentHash,
        startsAt: v.startsAt,
        updatedAt: sql`now()`,
      },
    });
}

export async function deleteGoogleEventRow(
  db: DbOrTx,
  userId: string,
  itemKey: string,
): Promise<void> {
  await db
    .delete(googleCalendarEvents)
    .where(and(eq(googleCalendarEvents.userId, userId), eq(googleCalendarEvents.itemKey, itemKey)));
}

// --- Занятость из Google ---

/** Заменяет всю прочитанную занятость пользователя новой. */
export async function replaceExternalBusy(
  db: DbOrTx,
  userId: string,
  intervals: { start: Date; end: Date }[],
): Promise<void> {
  await db.delete(externalBusy).where(eq(externalBusy.userId, userId));
  if (intervals.length === 0) return;
  await db
    .insert(externalBusy)
    .values(intervals.map((i) => ({ userId, startsAt: i.start, endsAt: i.end })));
}

export function listExternalBusyInRange(
  db: DbOrTx,
  userId: string,
  from: Date,
  to: Date,
): Promise<ExternalBusy[]> {
  return db
    .select()
    .from(externalBusy)
    .where(
      and(
        eq(externalBusy.userId, userId),
        sql`tstzrange(${externalBusy.startsAt}, ${externalBusy.endsAt}) && tstzrange(${ts(from)}, ${ts(to)})`,
      ),
    )
    .orderBy(asc(externalBusy.startsAt));
}
