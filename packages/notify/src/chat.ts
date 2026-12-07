// Чат события в Telegram: кто может в него вступить и кому слать приглашение.
// Ссылка — с заявкой на вступление; бот одобряет её только участникам события.
import { and, eq, inArray, schema, type DbOrTx } from '@standup/db';
import { CHAT_PARTICIPATION_STATUSES } from '@standup/domain';
import { time } from './format';
import type { ChatPoster } from './sender';

const { scheduledNotifications: sn, participations, eventStaff, events, telegramChats } = schema;

/** Кому слать приглашение при подключении чата: состав и ведущие (без самого организатора). */
export async function eventChatInvitees(db: DbOrTx, eventId: string): Promise<string[]> {
  const [event] = await db.select().from(events).where(eq(events.id, eventId));
  if (!event) return [];
  const [lineup, staff] = await Promise.all([
    db
      .select({ userId: participations.comedianId })
      .from(participations)
      .where(and(eq(participations.eventId, eventId), eq(participations.status, 'accepted'))),
    db
      .select({ userId: eventStaff.userId })
      .from(eventStaff)
      .where(and(eq(eventStaff.eventId, eventId), eq(eventStaff.status, 'accepted'))),
  ]);
  const ids = new Set([...lineup, ...staff].map((r) => r.userId));
  ids.delete(event.organizerId);
  return [...ids];
}

/**
 * Приглашения в чат события — по одному на человека и событие: повторное принятие в состав
 * второе сообщение не шлёт. Без подключённого чата ничего не делает.
 */
export async function inviteToEventChat(db: DbOrTx, eventId: string, userIds: string[], now: Date) {
  if (userIds.length === 0) return;
  const [event] = await db
    .select({ chatInviteLink: events.chatInviteLink, chatId: events.chatId })
    .from(events)
    .where(eq(events.id, eventId));
  if (!event?.chatInviteLink || !event.chatId) return;
  for (const userId of userIds) {
    await db
      .insert(sn)
      .values({
        userId,
        kind: 'event_chat_invite',
        eventId,
        sendAt: now,
        // Чат сменили — по новой ссылке пригласить ещё раз.
        dedupeKey: `event_chat_invite:${userId}:${eventId}:${event.chatId}`,
      })
      .onConflictDoNothing({ target: sn.dedupeKey });
  }
}

/** Пускать ли пользователя в чат: он участник (или штат) хотя бы одного события с этим чатом. */
export async function mayJoinEventChat(
  db: DbOrTx,
  telegramChatId: number,
  userId: string,
): Promise<boolean> {
  const linked = await db
    .select({ id: events.id, organizerId: events.organizerId })
    .from(events)
    .innerJoin(telegramChats, eq(telegramChats.id, events.chatId))
    .where(eq(telegramChats.telegramChatId, telegramChatId));
  if (linked.length === 0) return false;
  if (linked.some((e) => e.organizerId === userId)) return true;
  const ids = linked.map((e) => e.id);
  const [p] = await db
    .select({ id: participations.id })
    .from(participations)
    .where(
      and(
        inArray(participations.eventId, ids),
        eq(participations.comedianId, userId),
        inArray(participations.status, [...CHAT_PARTICIPATION_STATUSES]),
      ),
    )
    .limit(1);
  if (p) return true;
  const [s] = await db
    .select({ userId: eventStaff.userId })
    .from(eventStaff)
    .where(
      and(
        inArray(eventStaff.eventId, ids),
        eq(eventStaff.userId, userId),
        eq(eventStaff.status, 'accepted'),
      ),
    )
    .limit(1);
  return !!s;
}

/** Лимит Telegram на название группы. */
const CHAT_TITLE_MAX = 128;

/**
 * Название группы события: «12 дек, 20:00 · Площадка · Название» — в таймзоне площадки.
 * Длинное название события обрезается, дата и площадка остаются.
 */
export function eventChatTitle(e: {
  title: string;
  startsAt: Date;
  timezone: string;
  venueName: string;
}): string {
  const day = new Intl.DateTimeFormat('ru-RU', {
    timeZone: e.timezone,
    day: 'numeric',
    month: 'short',
  })
    .format(e.startsAt)
    .replace('.', '');
  const head = `${day}, ${time(e.startsAt, e.timezone)} · ${e.venueName} · `;
  const room = Math.max(CHAT_TITLE_MAX - head.length, 10);
  const title = e.title.length > room ? `${e.title.slice(0, room - 1)}…` : e.title;
  return `${head}${title}`.slice(0, CHAT_TITLE_MAX);
}

/** Название группы для события из базы (null — события или площадки нет). */
export async function chatTitleForEvent(db: DbOrTx, eventId: string): Promise<string | null> {
  const [row] = await db
    .select({ event: events, venue: schema.venues })
    .from(events)
    .innerJoin(schema.venues, eq(schema.venues.id, events.venueId))
    .where(eq(events.id, eventId));
  if (!row) return null;
  return eventChatTitle({
    title: row.event.title,
    startsAt: row.event.startsAt,
    timezone: row.venue.timezone,
    venueName: row.venue.name,
  });
}

/**
 * После правки события — обновить название его группы, если его ведёт бот (chat_title_auto).
 * В Telegram идём, только если название действительно поменялось.
 */
export async function refreshEventChatTitle(
  db: DbOrTx,
  poster: Pick<ChatPoster, 'setTitle'>,
  eventId: string,
): Promise<void> {
  const [row] = await db
    .select({ auto: events.chatTitleAuto, chat: telegramChats })
    .from(events)
    .innerJoin(telegramChats, eq(telegramChats.id, events.chatId))
    .where(eq(events.id, eventId));
  if (!row?.auto) return;
  const title = await chatTitleForEvent(db, eventId);
  if (!title || title === row.chat.title) return;
  const r = await poster.setTitle(row.chat.telegramChatId, title);
  if (r.status === 'ok') {
    await db.update(telegramChats).set({ title }).where(eq(telegramChats.id, row.chat.id));
  }
}
