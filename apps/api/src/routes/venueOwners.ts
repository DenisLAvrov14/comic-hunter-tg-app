// Кабинет владельца площадки: запросы доступа, представители, события на площадке.
// Организатор просит доступ к площадке с владельцем; владелец одобряет, отклоняет, снимает.
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  deleteRepresentative,
  findRepresentative,
  findVenue,
  getUserRoles,
  inArray,
  listOwnedVenueEvents,
  listOwnedVenues,
  listVenueRepresentatives,
  putRepresentative,
  schema,
  searchOrganizerPeople,
  type Db,
  type DbOrTx,
  type PersonRow,
  type Venue as VenueRow,
} from '@standup/db';
import { accessRequestError, venueEventAccess, type NotificationKind } from '@standup/domain';
import {
  RepresentativeSearchQuery,
  ru,
  type RepresentativeCandidate,
  type OwnedVenue,
  type VenueAccessResult,
  type VenuePerson,
} from '@standup/shared';
import { upsertNotification } from '@standup/notify';
import { ApiError } from '../errors';
import type { FileStorage } from '../storage';
import { toVenue, venuePhotosById } from './reference';

const { cities } = schema;

const VenueParams = z.object({ id: z.string().uuid() });
const RepParams = z.object({ id: z.string().uuid(), userId: z.string().uuid() });

const personName = (p: PersonRow) =>
  p.displayName ?? [p.firstName, p.lastName].filter(Boolean).join(' ');

function toCandidate(p: PersonRow): RepresentativeCandidate {
  return {
    id: p.id,
    name: personName(p),
    telegramUsername: p.telegramUsername,
    contact: p.contact,
  };
}

/** Сообщение в бот о площадке: одно на человека, площадку и момент. */
async function notify(
  db: DbOrTx,
  userId: string,
  kind: NotificationKind,
  venue: VenueRow,
  payload: Record<string, unknown> = {},
) {
  const now = new Date();
  await upsertNotification(db, {
    userId,
    kind,
    sendAt: now,
    dedupeKey: `${kind}:${userId}:${venue.id}:${now.getTime()}`,
    payload: { venueId: venue.id, name: venue.name, ...payload },
  });
}

export const venueOwnerRoutes: FastifyPluginAsync<{ db: Db; storage: FileStorage }> = async (
  app,
  { db, storage },
) => {
  app.addHook('onRequest', app.authenticate);
  const t = ru.app.ownedVenues;

  /** Площадки владельца целиком — ответ кабинета и всех его действий. */
  async function ownedVenues(ownerId: string): Promise<OwnedVenue[]> {
    const list = await listOwnedVenues(db, ownerId);
    const ids = list.map((v) => v.id);
    const [reps, events, photos, cityRows] = await Promise.all([
      listVenueRepresentatives(db, ids),
      listOwnedVenueEvents(db, ids, new Date()),
      venuePhotosById(db, ids),
      ids.length
        ? db
            .select({ id: cities.id, name: cities.name })
            .from(cities)
            .where(
              inArray(
                cities.id,
                list.map((v) => v.cityId),
              ),
            )
        : Promise.resolve([]),
    ]);
    const cityName = new Map(cityRows.map((c) => [c.id, c.name]));
    const person = (r: (typeof reps)[number]): VenuePerson => ({
      ...toCandidate(r.person),
      since: r.createdAt.toISOString(),
    });
    return list.map((venue) => ({
      venue: toVenue(storage, venue, ownerId, photos.get(venue.id)),
      cityName: cityName.get(venue.cityId) ?? '',
      requests: reps.filter((r) => r.venueId === venue.id && r.status === 'pending').map(person),
      representatives: reps
        .filter((r) => r.venueId === venue.id && r.status === 'approved')
        .map(person),
      events: events
        .filter((e) => e.venueId === venue.id)
        .map((e) => ({
          id: e.id,
          title: e.title,
          startsAt: e.startsAt.toISOString(),
          organizerName: e.organizerName ?? e.firstName,
        })),
    }));
  }

  /** Площадка, которой владеет пользователь; чужая — 404. */
  async function ownVenue(venueId: string, userId: string): Promise<VenueRow> {
    const venue = await findVenue(db, venueId);
    if (!venue || venue.ownerId !== userId) throw new ApiError('NOT_FOUND');
    return venue;
  }

  app.get('/me/venues/owned', (req) => ownedVenues(req.user.sub));

  app.get('/me/venues/candidates', async (req): Promise<RepresentativeCandidate[]> => {
    const { q } = RepresentativeSearchQuery.parse(req.query);
    if ((await listOwnedVenues(db, req.user.sub)).length === 0) throw new ApiError('NOT_FOUND');
    return (await searchOrganizerPeople(db, q)).map(toCandidate);
  });

  // --- Организатор просит доступ ---

  app.post('/venues/:id/access-request', async (req): Promise<VenueAccessResult> => {
    const { id } = VenueParams.parse(req.params);
    const userId = req.user.sub;
    const venue = await findVenue(db, id);
    if (!venue || venue.status !== 'approved') throw new ApiError('NOT_FOUND');
    const current = await findRepresentative(db, id, userId);
    const isOrganizer = (await getUserRoles(db, userId)).includes('organizer');
    const error = accessRequestError(userId, venue, current, isOrganizer);
    if (error) throw new ApiError('INVALID_TRANSITION', t.accessErrors[error]);
    await db.transaction(async (tx) => {
      await putRepresentative(tx, { venueId: id, userId, status: 'pending', now: new Date() });
      await notify(tx, venue.ownerId!, 'venue_access_requested', venue, { userId });
    });
    return { access: 'pending' };
  });

  /** Отменить свой запрос (или выйти из представителей). */
  app.delete('/venues/:id/access-request', async (req): Promise<VenueAccessResult> => {
    const { id } = VenueParams.parse(req.params);
    const venue = await findVenue(db, id);
    if (!venue) throw new ApiError('NOT_FOUND');
    await deleteRepresentative(db, id, req.user.sub);
    return { access: venueEventAccess(req.user.sub, venue, null) };
  });

  // --- Владелец решает ---

  /** Одобрить запрос или добавить организатора сразу. */
  app.put('/venues/:id/representatives/:userId', async (req): Promise<OwnedVenue[]> => {
    const { id, userId } = RepParams.parse(req.params);
    const venue = await ownVenue(id, req.user.sub);
    if (userId === req.user.sub) {
      throw new ApiError('VALIDATION', t.accessErrors.is_owner, { field: 'userId' });
    }
    if (!(await getUserRoles(db, userId)).includes('organizer')) {
      throw new ApiError('VALIDATION', t.accessErrors.not_organizer, { field: 'userId' });
    }
    await db.transaction(async (tx) => {
      const before = await findRepresentative(tx, id, userId);
      if (before === 'approved') return;
      await putRepresentative(tx, { venueId: id, userId, status: 'approved', now: new Date() });
      await notify(tx, userId, 'venue_access_granted', venue);
    });
    return ownedVenues(req.user.sub);
  });

  /** Отклонить запрос или убрать представителя. */
  app.delete('/venues/:id/representatives/:userId', async (req): Promise<OwnedVenue[]> => {
    const { id, userId } = RepParams.parse(req.params);
    const venue = await ownVenue(id, req.user.sub);
    await db.transaction(async (tx) => {
      const before = await deleteRepresentative(tx, id, userId);
      if (before === 'pending') await notify(tx, userId, 'venue_access_declined', venue);
      if (before === 'approved') await notify(tx, userId, 'venue_access_revoked', venue);
    });
    return ownedVenues(req.user.sub);
  });
};
