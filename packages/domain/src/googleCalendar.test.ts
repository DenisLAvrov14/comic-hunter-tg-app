import { describe, expect, it } from 'vitest';
import {
  GOOGLE_ITEM_PROPERTY,
  calendarItemHash,
  extractBusyIntervals,
  planCalendarSync,
  type CalendarItem,
  type SyncedRow,
} from './googleCalendar';

const at = (iso: string) => new Date(iso);
const item = (key: string, start: string, summary = 'Опен'): CalendarItem => ({
  key,
  start: at(start),
  end: new Date(at(start).getTime() + 2 * 3600_000),
  summary,
  description: '',
  location: null,
});
const row = (i: CalendarItem, calendarId = 'cal', hash = calendarItemHash(i)): SyncedRow => ({
  key: i.key,
  calendarId,
  googleEventId: `g-${i.key}`,
  hash,
  startsAt: i.start,
});
const horizon = at('2026-12-05T00:00Z');

describe('planCalendarSync', () => {
  it('новые записи создаёт, неизменённые не трогает', () => {
    const a = item('participation:a', '2026-12-10T17:00Z');
    const b = item('busy:b', '2026-12-11T17:00Z');
    const plan = planCalendarSync({
      desired: [a, b],
      synced: [row(a)],
      targetCalendarId: 'cal',
      horizon,
    });
    expect(plan.create.map((i) => i.key)).toEqual(['busy:b']);
    expect(plan.update).toEqual([]);
    expect(plan.remove).toEqual([]);
  });

  it('изменённую запись обновляет', () => {
    const a = item('participation:a', '2026-12-10T17:00Z');
    const moved = item('participation:a', '2026-12-10T18:00Z');
    const plan = planCalendarSync({
      desired: [moved],
      synced: [row(a)],
      targetCalendarId: 'cal',
      horizon,
    });
    expect(plan.update).toHaveLength(1);
    expect(plan.update[0]!.item.start).toEqual(moved.start);
  });

  it('исчезнувшую будущую запись удаляет, прошедшую оставляет как историю', () => {
    const future = item('participation:f', '2026-12-10T17:00Z');
    const past = item('participation:p', '2026-11-20T17:00Z');
    const plan = planCalendarSync({
      desired: [],
      synced: [row(future), row(past)],
      targetCalendarId: 'cal',
      horizon,
    });
    expect(plan.remove.map((r) => r.key)).toEqual(['participation:f']);
  });

  it('при смене календаря запись переезжает: удалить из старого и создать в новом', () => {
    const a = item('participation:a', '2026-12-10T17:00Z');
    const plan = planCalendarSync({
      desired: [a],
      synced: [row(a, 'old')],
      targetCalendarId: 'new',
      horizon,
    });
    expect(plan.remove.map((r) => r.calendarId)).toEqual(['old']);
    expect(plan.create.map((i) => i.key)).toEqual(['participation:a']);
  });
});

describe('calendarItemHash', () => {
  it('меняется при изменении содержимого и стабилен без изменений', () => {
    const a = item('participation:a', '2026-12-10T17:00Z');
    expect(calendarItemHash(a)).toBe(calendarItemHash({ ...a }));
    expect(calendarItemHash(a)).not.toBe(calendarItemHash({ ...a, summary: 'Концерт' }));
  });
});

describe('extractBusyIntervals', () => {
  const ev = (start: string, end: string, extra: object = {}) => ({
    status: 'confirmed',
    start: { dateTime: start },
    end: { dateTime: end },
    ...extra,
  });

  it('берёт обычные события и склеивает пересекающиеся и смежные', () => {
    const busy = extractBusyIntervals([
      ev('2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z'),
      ev('2026-12-10T10:30:00Z', '2026-12-10T12:00:00Z'),
      ev('2026-12-10T12:00:00Z', '2026-12-10T13:00:00Z'),
      ev('2026-12-10T15:00:00Z', '2026-12-10T16:00:00Z'),
    ]);
    expect(busy.map((w) => [w.start.toISOString(), w.end.toISOString()])).toEqual([
      ['2026-12-10T10:00:00.000Z', '2026-12-10T13:00:00.000Z'],
      ['2026-12-10T15:00:00.000Z', '2026-12-10T16:00:00.000Z'],
    ]);
  });

  it('не считает занятостью: отменённые, «свободен», весь день, отказ и наши записи', () => {
    const busy = extractBusyIntervals([
      ev('2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z', { status: 'cancelled' }),
      ev('2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z', { transparency: 'transparent' }),
      { status: 'confirmed', start: { date: '2026-12-10' }, end: { date: '2026-12-11' } },
      ev('2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z', {
        attendees: [{ self: true, responseStatus: 'declined' }],
      }),
      ev('2026-12-10T10:00:00Z', '2026-12-10T11:00:00Z', {
        extendedProperties: { private: { [GOOGLE_ITEM_PROPERTY]: 'participation:a' } },
      }),
      ev('2026-12-10T11:00:00Z', '2026-12-10T11:00:00Z'),
    ]);
    expect(busy).toEqual([]);
  });
});
