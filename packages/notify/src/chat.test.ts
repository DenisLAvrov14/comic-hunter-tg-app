import { describe, expect, it } from 'vitest';
import { eventChatTitle } from './chat';

describe('eventChatTitle', () => {
  const startsAt = new Date('2026-12-12T15:00:00Z');

  it('дата и время — по таймзоне площадки, затем площадка и событие', () => {
    expect(
      eventChatTitle({
        title: 'Ночной микрофон',
        startsAt,
        timezone: 'Asia/Almaty',
        venueName: 'Бар Х',
      }),
    ).toBe('12 дек, 20:00 · Бар Х · Ночной микрофон');
  });

  it('длинное название обрезается до лимита Telegram, дата и площадка остаются', () => {
    const title = eventChatTitle({
      title: 'О'.repeat(300),
      startsAt,
      timezone: 'Europe/Moscow',
      venueName: 'Клуб',
    });
    expect(title.length).toBeLessThanOrEqual(128);
    expect(title.startsWith('12 дек, 18:00 · Клуб · ООО')).toBe(true);
    expect(title.endsWith('…')).toBe(true);
  });
});
