// Даты событий показываются в таймзоне площадки (SPEC §11).
const cache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string, opts: Intl.DateTimeFormatOptions) {
  const key = tz + JSON.stringify(opts);
  let f = cache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, ...opts });
    cache.set(key, f);
  }
  return f;
}

/** «пт, 6 ноября, 20:00» */
export function formatDateTime(iso: string, tz: string): string {
  return fmt(tz, {
    weekday: 'short',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

/** Части даты для плитки в карточке: { day: '9', month: 'дек', weekday: 'ср' }. */
export function dateTile(iso: string, tz: string): { day: string; month: string; weekday: string } {
  const parts = Object.fromEntries(
    fmt(tz, { weekday: 'short', day: 'numeric', month: 'short' })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value.replace('.', '')]),
  );
  return { day: parts.day ?? '', month: parts.month ?? '', weekday: parts.weekday ?? '' };
}

/** Часовой пояс телефона: подпись «время площадки» нужна, только если он другой. */
export function deviceTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** «20:00» */
export function formatTime(iso: string, tz: string): string {
  return fmt(tz, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
}

/** «20:00–20:07» */
export function formatRange(start: string, end: string, tz: string): string {
  return `${formatTime(start, tz)}–${formatTime(end, tz)}`;
}

/** Даты без времени, yyyy-MM-dd: «12 ноября», «12–14 ноября», «28 ноября – 2 декабря». */
export function formatDayRange(from: string, to: string): string {
  const parts = (date: string) =>
    Object.fromEntries(
      fmt('UTC', { day: 'numeric', month: 'long' })
        .formatToParts(new Date(`${date}T00:00:00Z`))
        .map((p) => [p.type, p.value]),
    );
  const [a, b] = [parts(from), parts(to)];
  if (from === to) return `${a.day} ${a.month}`;
  if (a.month === b.month) return `${a.day}–${b.day} ${b.month}`;
  return `${a.day} ${a.month} – ${b.day} ${b.month}`;
}

/** Части местного времени площадки для формы: { date: '2026-11-06', time: '20:00' }. */
export function toLocalParts(iso: string, tz: string): { date: string; time: string } {
  const parts = Object.fromEntries(
    fmt(tz, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

/** Сегодня в формате yyyy-MM-dd по таймзоне устройства. */
export function todayLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** День события относительно «сейчас» в таймзоне площадки: «сегодня», «завтра», «22.01». */
export function dayLabel(
  iso: string,
  tz: string,
  words: { today: string; tomorrow: string },
  now = new Date(),
): string {
  const day = toLocalParts(iso, tz).date;
  const today = toLocalParts(now.toISOString(), tz).date;
  const tomorrow = toLocalParts(new Date(now.getTime() + 86_400_000).toISOString(), tz).date;
  if (day === today) return words.today;
  if (day === tomorrow) return words.tomorrow;
  return fmt(tz, { day: '2-digit', month: '2-digit' }).format(new Date(iso));
}
