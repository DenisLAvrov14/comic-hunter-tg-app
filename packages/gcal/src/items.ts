import {
  listAcceptedForEvents,
  listFeedBusySlots,
  listFeedGigs,
  type Db,
  type DbOrTx,
} from '@standup/db';
import {
  computeSlotWindows,
  eventWindow,
  GOOGLE_ITEM_PROPERTY,
  type CalendarItem,
  type Window,
} from '@standup/domain';
import { ru } from '@standup/shared';
import type { GoogleEventBody } from './client';

type Gig = Awaited<ReturnType<typeof listFeedGigs>>[number];

/** Окна на сцене для выступлений комика (по составам их событий). */
export async function gigStageWindows(
  db: DbOrTx,
  gigs: Pick<Gig, 'event' | 'participation'>[],
): Promise<Map<string, Window>> {
  const lineups = await listAcceptedForEvents(
    db,
    gigs.map((g) => g.event.id),
  );
  return new Map(
    gigs.map((g) => {
      const w = computeSlotWindows(
        g.event,
        lineups.filter((l) => l.eventId === g.event.id),
      ).get(g.participation.id);
      return [g.participation.id, w ?? eventWindow(g.event)];
    }),
  );
}

function hhmm(at: Date, tz: string) {
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);
}

/**
 * Всё, что должно быть в Google Календаре комика начиная с `horizon`: принятые выступления
 * (отменённые и снятые — нет, их запись удаляется), занятость и свои выступления.
 */
export async function desiredCalendarItems(
  db: Db,
  userId: string,
  horizon: Date,
): Promise<CalendarItem[]> {
  const t = ru.ics;
  const [allGigs, busy] = await Promise.all([
    listFeedGigs(db, userId, horizon, horizon),
    listFeedBusySlots(db, userId, horizon),
  ]);
  const gigs = allGigs.filter((g) => !g.cancelled);
  const windows = await gigStageWindows(db, gigs);
  const items: CalendarItem[] = gigs.map((g) => {
    const stage = windows.get(g.participation.id);
    return {
      key: `participation:${g.participation.id}`,
      start: g.event.startsAt,
      end: g.event.windowEndsAt,
      summary: t.summary(g.event.title, g.venue.name),
      location: `${g.venue.name}, ${g.venue.address}`,
      description: [
        g.participation.position ? t.position(g.participation.position) : null,
        stage ? t.stage(hhmm(stage.start, g.venue.timezone)) : null,
        t.address(g.venue.address),
        t.confirmation[g.participation.dayConfirmation],
        '',
        ru.google.eventFooter,
      ]
        .filter((l) => l !== null)
        .join('\n'),
    };
  });
  for (const b of busy) {
    items.push({
      key: `busy:${b.id}`,
      start: b.startsAt,
      end: b.endsAt,
      summary: b.kind === 'busy' ? t.busy(b.title) : t.manual(b.title ?? t.manualDefault),
      location: b.venueText,
      description: ru.google.eventFooter,
    });
  }
  return items;
}

/** Тело события для Calendar API. Метка в extendedProperties — чтобы не читать его как занятость. */
export function toGoogleEvent(item: CalendarItem): GoogleEventBody {
  return {
    summary: item.summary,
    description: item.description,
    ...(item.location ? { location: item.location } : {}),
    start: { dateTime: item.start.toISOString() },
    end: { dateTime: item.end.toISOString() },
    extendedProperties: { private: { [GOOGLE_ITEM_PROPERTY]: item.key } },
  };
}
