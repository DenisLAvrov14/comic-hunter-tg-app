// Синхронизация с Google Календарём: что записать, обновить и удалить; какая занятость
// в Google считается занятостью комика. Без I/O — запросы к Google делает @standup/gcal.
import type { Window } from './slots';

/** Запись, которая должна лежать в Google: выступление, занятость или своё выступление. */
export interface CalendarItem {
  /** participation:<id> | busy:<id> — стабильный ключ, по нему ищем уже записанное. */
  key: string;
  start: Date;
  end: Date;
  summary: string;
  description: string;
  location: string | null;
}

/** Что уже записано в Google (строка google_calendar_events). */
export interface SyncedRow {
  key: string;
  calendarId: string;
  googleEventId: string;
  hash: string;
  startsAt: Date;
}

export interface SyncPlan {
  create: CalendarItem[];
  update: { item: CalendarItem; row: SyncedRow }[];
  remove: SyncedRow[];
}

/** FNV-1a: короткий отпечаток содержимого записи, чтобы не переписывать неизменённое. */
export function calendarItemHash(item: CalendarItem): string {
  const text = JSON.stringify([
    item.start.toISOString(),
    item.end.toISOString(),
    item.summary,
    item.description,
    item.location,
  ]);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * План синхронизации. `desired` — всё актуальное начиная с `horizon`; записанное раньше
 * горизонта не трогаем (прошедшие выступления остаются в календаре как история).
 * Сменился календарь назначения — запись переезжает: удалить из старого, создать в новом.
 */
export function planCalendarSync(p: {
  desired: readonly CalendarItem[];
  synced: readonly SyncedRow[];
  targetCalendarId: string;
  horizon: Date;
}): SyncPlan {
  const plan: SyncPlan = { create: [], update: [], remove: [] };
  const byKey = new Map(p.synced.map((r) => [r.key, r]));
  const wanted = new Set<string>();
  for (const item of p.desired) {
    wanted.add(item.key);
    const row = byKey.get(item.key);
    if (!row) plan.create.push(item);
    else if (row.calendarId !== p.targetCalendarId) {
      plan.remove.push(row);
      plan.create.push(item);
    } else if (row.hash !== calendarItemHash(item)) plan.update.push({ item, row });
  }
  for (const row of p.synced) {
    if (wanted.has(row.key)) continue;
    // В прошлом и не в списке — история, оставляем. Переезд календаря её тоже не касается.
    if (row.startsAt < p.horizon) continue;
    plan.remove.push(row);
  }
  return plan;
}

/** Событие Google в том виде, в каком его отдаёт events.list (нужные поля). */
export interface GoogleEventLite {
  status?: string;
  transparency?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: { self?: boolean; responseStatus?: string }[];
  extendedProperties?: { private?: Record<string, string> };
}

/** Метка наших записей в Google: их не считаем внешней занятостью. */
export const GOOGLE_ITEM_PROPERTY = 'standupCalendarKey';

/**
 * Занятость из событий Google. Не считаются: отменённые, «свободен» (transparent),
 * события на весь день (дни рождения, праздники), те, от которых комик отказался,
 * и наши собственные записи. Пересекающиеся и смежные интервалы склеиваются.
 */
export function extractBusyIntervals(events: readonly GoogleEventLite[]): Window[] {
  const intervals: Window[] = [];
  for (const e of events) {
    if (e.status === 'cancelled' || e.transparency === 'transparent') continue;
    if (e.extendedProperties?.private?.[GOOGLE_ITEM_PROPERTY]) continue;
    if (!e.start?.dateTime || !e.end?.dateTime) continue;
    if (e.attendees?.some((a) => a.self && a.responseStatus === 'declined')) continue;
    const start = new Date(e.start.dateTime);
    const end = new Date(e.end.dateTime);
    if (!(end > start)) continue;
    intervals.push({ start, end });
  }
  intervals.sort((a, b) => a.start.getTime() - b.start.getTime());
  const merged: Window[] = [];
  for (const w of intervals) {
    const last = merged[merged.length - 1];
    if (last && w.start <= last.end) {
      if (w.end > last.end) last.end = w.end;
    } else merged.push({ start: w.start, end: w.end });
  }
  return merged;
}
