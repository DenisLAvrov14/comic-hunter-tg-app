// Владельцы площадок и их представители: кто ставит события на площадке с владельцем.
import { and, asc, count, eq, gte, ilike, inArray, isNull, ne, or } from 'drizzle-orm';
import type { DbOrTx } from './events';
import { peopleQuery, person, toPerson, type PersonRow, type RawPerson } from './admin';
import {
  cities,
  comedianProfiles,
  events,
  organizerProfiles,
  userRoles,
  users,
  venueRepresentatives,
  venues,
  type Venue,
} from '../schema';

export type RepresentativeStatus = 'pending' | 'approved';

export async function findRepresentative(
  db: DbOrTx,
  venueId: string,
  userId: string,
): Promise<RepresentativeStatus | null> {
  const [row] = await db
    .select({ status: venueRepresentatives.status })
    .from(venueRepresentatives)
    .where(and(eq(venueRepresentatives.venueId, venueId), eq(venueRepresentatives.userId, userId)));
  return row?.status ?? null;
}

/** Статусы пользователя по площадкам: venueId → pending | approved. */
export async function listUserRepresentations(
  db: DbOrTx,
  userId: string,
): Promise<Map<string, RepresentativeStatus>> {
  const rows = await db
    .select({ venueId: venueRepresentatives.venueId, status: venueRepresentatives.status })
    .from(venueRepresentatives)
    .where(eq(venueRepresentatives.userId, userId));
  return new Map(rows.map((r) => [r.venueId, r.status]));
}

/** Запрос доступа или одобрение; повтор с тем же статусом ничего не меняет. */
export async function putRepresentative(
  db: DbOrTx,
  data: { venueId: string; userId: string; status: RepresentativeStatus; now: Date },
) {
  const decidedAt = data.status === 'approved' ? data.now : null;
  const [row] = await db
    .insert(venueRepresentatives)
    .values({ venueId: data.venueId, userId: data.userId, status: data.status, decidedAt })
    .onConflictDoUpdate({
      target: [venueRepresentatives.venueId, venueRepresentatives.userId],
      set: { status: data.status, decidedAt },
    })
    .returning();
  return row!;
}

/** Отказ, снятие или отмена своего запроса. Возвращает прежний статус (null — не было). */
export async function deleteRepresentative(
  db: DbOrTx,
  venueId: string,
  userId: string,
): Promise<RepresentativeStatus | null> {
  const [row] = await db
    .delete(venueRepresentatives)
    .where(and(eq(venueRepresentatives.venueId, venueId), eq(venueRepresentatives.userId, userId)))
    .returning({ status: venueRepresentatives.status });
  return row?.status ?? null;
}

export async function listOwnedVenues(db: DbOrTx, ownerId: string): Promise<Venue[]> {
  return db.select().from(venues).where(eq(venues.ownerId, ownerId)).orderBy(asc(venues.name));
}

export async function countOwnedVenues(db: DbOrTx, ownerId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(venues).where(eq(venues.ownerId, ownerId));
  return row?.n ?? 0;
}

/** Запросы доступа к площадкам владельца, ждущие ответа, — для счётчика. */
export async function countPendingAccessRequests(db: DbOrTx, ownerId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(venueRepresentatives)
    .innerJoin(venues, eq(venues.id, venueRepresentatives.venueId))
    .where(and(eq(venues.ownerId, ownerId), eq(venueRepresentatives.status, 'pending')));
  return row?.n ?? 0;
}

export interface RepresentativeRow {
  venueId: string;
  status: RepresentativeStatus;
  createdAt: Date;
  person: PersonRow;
}

export async function listVenueRepresentatives(
  db: DbOrTx,
  venueIds: string[],
): Promise<RepresentativeRow[]> {
  if (venueIds.length === 0) return [];
  const rows = await db
    .select({
      venueId: venueRepresentatives.venueId,
      status: venueRepresentatives.status,
      createdAt: venueRepresentatives.createdAt,
      ...person,
    })
    .from(venueRepresentatives)
    .innerJoin(users, eq(users.id, venueRepresentatives.userId))
    .leftJoin(organizerProfiles, eq(organizerProfiles.userId, users.id))
    .leftJoin(comedianProfiles, eq(comedianProfiles.userId, users.id))
    .where(and(inArray(venueRepresentatives.venueId, venueIds), isNull(users.deletedAt)))
    .orderBy(asc(venueRepresentatives.createdAt));
  return rows.map(({ venueId, status, createdAt, ...p }) => ({
    venueId,
    status,
    createdAt,
    person: toPerson(p as RawPerson),
  }));
}

/** Ближайшие события на площадках (кроме отменённых и черновиков) — владельцу. */
export async function listOwnedVenueEvents(db: DbOrTx, venueIds: string[], now: Date) {
  if (venueIds.length === 0) return [];
  return db
    .select({
      id: events.id,
      venueId: events.venueId,
      title: events.title,
      startsAt: events.startsAt,
      organizerId: events.organizerId,
      organizerName: organizerProfiles.displayName,
      firstName: users.firstName,
    })
    .from(events)
    .innerJoin(users, eq(users.id, events.organizerId))
    .leftJoin(organizerProfiles, eq(organizerProfiles.userId, events.organizerId))
    .where(
      and(
        inArray(events.venueId, venueIds),
        gte(events.windowEndsAt, now),
        ne(events.status, 'cancelled'),
        ne(events.status, 'draft'),
      ),
    )
    .orderBy(asc(events.startsAt))
    .limit(100);
}

export interface OwnedVenueRow {
  venue: Venue;
  cityName: string;
  owner: PersonRow;
}

/** Все площадки с владельцами — для админки. */
export async function listVenueOwners(db: DbOrTx): Promise<OwnedVenueRow[]> {
  const rows = await db
    .select({ venue: venues, cityName: cities.name, ...person })
    .from(venues)
    .innerJoin(cities, eq(cities.id, venues.cityId))
    .innerJoin(users, eq(users.id, venues.ownerId))
    .leftJoin(organizerProfiles, eq(organizerProfiles.userId, users.id))
    .leftJoin(comedianProfiles, eq(comedianProfiles.userId, users.id))
    .orderBy(asc(cities.name), asc(venues.name));
  return rows.map(({ venue, cityName, ...p }) => ({
    venue,
    cityName,
    owner: toPerson(p as RawPerson),
  }));
}

/** Организаторы по имени или @нику — владелец добавляет представителя. */
export async function searchOrganizerPeople(
  db: DbOrTx,
  query: string,
  limit = 20,
): Promise<PersonRow[]> {
  const q = query.trim().replace(/^@/, '');
  if (!q) return [];
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await peopleQuery(db)
    .innerJoin(userRoles, and(eq(userRoles.userId, users.id), eq(userRoles.role, 'organizer')))
    .where(
      and(
        isNull(users.deletedAt),
        or(
          ilike(users.firstName, pattern),
          ilike(users.lastName, pattern),
          ilike(users.telegramUsername, pattern),
          ilike(organizerProfiles.displayName, pattern),
        ),
      ),
    )
    .orderBy(asc(users.firstName))
    .limit(limit);
  return rows.map(toPerson);
}
