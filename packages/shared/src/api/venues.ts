import { z } from 'zod';
import { EventFormat } from './events';
import { Venue } from './profiles';

/** Событие в афише площадки. */
export const AfishaEvent = z.object({
  id: z.string().uuid(),
  title: z.string(),
  format: EventFormat,
  startsAt: z.string(),
});
export type AfishaEvent = z.infer<typeof AfishaEvent>;

/**
 * Может ли текущий пользователь ставить события на площадку: open — владельца нет;
 * owner — он владелец; representative — владелец разрешил; pending — ждёт ответа; none — нет;
 * closed — владельца сняли, событий нет до назначения нового.
 */
export const VenueEventAccess = z.enum([
  'open',
  'owner',
  'representative',
  'pending',
  'none',
  'closed',
]);
export type VenueEventAccess = z.infer<typeof VenueEventAccess>;

/** Площадка в списке и ближайшие события на ней. */
export const VenueListItem = Venue.extend({
  /**
   * Владелец, а без него — кто добавил. Только для админа; остальным — null: владельца
   * площадки в карточке не показываем.
   */
  owner: z
    .object({
      name: z.string(),
      telegramUsername: z.string().nullable(),
      contact: z.string().nullable(),
    })
    .nullable(),
  afisha: z.object({ total: z.number().int(), items: z.array(AfishaEvent) }),
  access: VenueEventAccess,
});
export type VenueListItem = z.infer<typeof VenueListItem>;

/** Человек в кабинете владельца: представитель или тот, кто просит доступ. */
export const VenuePerson = z.object({
  id: z.string().uuid(),
  name: z.string(),
  telegramUsername: z.string().nullable(),
  contact: z.string().nullable(),
  /** Когда попросил доступ (или когда добавлен). */
  since: z.string(),
});
export type VenuePerson = z.infer<typeof VenuePerson>;

/** Площадка в кабинете владельца. */
export const OwnedVenue = z.object({
  venue: Venue,
  cityName: z.string(),
  /** Просят доступ — ждут ответа владельца. */
  requests: z.array(VenuePerson),
  representatives: z.array(VenuePerson),
  /** Ближайшие события на площадке — кто и что поставил. */
  events: z.array(
    z.object({
      id: z.string().uuid(),
      title: z.string(),
      startsAt: z.string(),
      organizerName: z.string(),
    }),
  ),
});
export type OwnedVenue = z.infer<typeof OwnedVenue>;

export const VenueAccessResult = z.object({ access: VenueEventAccess });
export type VenueAccessResult = z.infer<typeof VenueAccessResult>;

export const RepresentativeSearchQuery = z.object({ q: z.string().trim().min(2).max(64) });

/** Организатор в поиске владельца (добавить представителя). */
export const RepresentativeCandidate = VenuePerson.omit({ since: true });
export type RepresentativeCandidate = z.infer<typeof RepresentativeCandidate>;
