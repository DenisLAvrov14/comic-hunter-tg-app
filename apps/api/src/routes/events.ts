import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import {
  countBadges,
  countParticipationsByEvent,
  countPastGigs,
  createEvent,
  listAcceptedForEvents,
  listEventsOnDate,
  findComedians,
  findEvent,
  findEventByLinkToken,
  findEventWithRefs,
  findUserParticipation,
  getUserRoles,
  listComedianParticipations,
  listOpenEvents,
  listOrganizerEvents,
  listPhotos,
  lockEvent,
  recordParticipationEvent,
  findUserById,
  listTripsForSearch,
  searchComedians,
  updateEvent,
  upsertParticipation,
  type Db,
  type Event,
  type Venue,
  countPendingAccessRequests,
  countPendingVenues,
  findRepresentative,
} from '@standup/db';
import {
  can,
  canSeeVenue,
  canUseVenue,
  eventWindow,
  initialStatus,
  isActive,
  localToUtc,
  shiftLocalDays,
  utcToLocal,
} from '@standup/domain';
import {
  ApplicationRequest,
  ComediansQuery,
  EventInput,
  EventPatch,
  EventsQuery,
  InvitationsRequest,
  MapQuery,
  ParticipationActionRequest,
  type Badges,
  type MapEvent,
  type ComedianSearchItem,
  type ComedianCard,
  type EventDetails,
  type EventSummary,
  type Inbox,
  type InvitationsResponse,
  type Lineup,
  type MyParticipation,
  COMEDIAN_SEARCH_LIMIT,
  ru,
} from '@standup/shared';
import {
  enqueueNow,
  notifyEventParticipants,
  notifyTransition,
  rescheduleForEvent,
  rescheduleForParticipation,
} from '@standup/notify';
import { ApiError } from '../errors';
import {
  eventResource,
  loadEventDetails,
  loadLineup,
  newLinkToken,
  scheduleConflicts,
  toComedianBrief,
  toEventSummary,
  toMyParticipation,
  windowEnd,
} from '../services/events';
import { tryAutoAccept } from '../services/autoAccept';
import { toExperience, toPhoto } from '../services/me';
import { applyParticipationAction } from '../services/participations';
import type { FileStorage } from '../storage';

const IdParams = z.object({ id: z.string().uuid() });
const TokenParams = z.object({ token: z.string().min(10).max(100) });
const WhenQuery = z.object({ when: z.enum(['upcoming', 'past']).default('upcoming') });
const DuplicateRequest = z.object({ startsAtLocal: z.string().optional() }).default({});

export const eventRoutes: FastifyPluginAsync<{
  db: Db;
  storage: FileStorage;
  onEventChanged: (eventId: string) => Promise<void>;
}> = async (app, { db, storage, onEventChanged }) => {
  app.addHook('onRequest', app.authenticate);

  async function requireRole(userId: string, role: 'comedian' | 'organizer') {
    // Роль пользователя, а не право на событие — can() здесь не нужен.
    const roles = await getUserRoles(db, userId);
    if (!roles.includes(role)) throw new ApiError('FORBIDDEN');
  }

  async function requireVenue(venueId: string): Promise<Venue> {
    const venue = await db.query.venues.findFirst({ where: (v, { eq }) => eq(v.id, venueId) });
    if (!venue) throw new ApiError('VALIDATION', 'Площадка не найдена', { field: 'venueId' });
    return venue;
  }

  /**
   * Площадка для события: только проверенная и с доступом (владелец, его представители или
   * открытая площадка без владельца). Площадка, которая уже стоит в событии (`currentId`),
   * остаётся при любом статусе.
   */
  async function requireUsableVenue(userId: string, venueId: string, currentId?: string) {
    const venue = await requireVenue(venueId);
    const representative = venue.ownerId ? await findRepresentative(db, venueId, userId) : null;
    if (!canUseVenue(userId, venue, { current: venueId === currentId, representative })) {
      if (venue.status === 'approved') {
        const message =
          venue.ownerId === null ? ru.app.ownedVenues.closed : ru.app.ownedVenues.ownerOnly;
        throw new ApiError('VALIDATION', message, { field: 'venueId' });
      }
      if (venue.status === 'pending' && canSeeVenue(userId, venue)) {
        throw new ApiError('VALIDATION', ru.app.venues.pendingHint, { field: 'venueId' });
      }
      if (canSeeVenue(userId, venue)) {
        throw new ApiError('VALIDATION', 'Площадка отклонена администратором', {
          field: 'venueId',
        });
      }
      throw new ApiError('VALIDATION', 'Площадка не найдена', { field: 'venueId' });
    }
    return venue;
  }

  /** Событие + проверка права. Нет права видеть — 404, чтобы не раскрывать существование. */
  async function eventFor(userId: string, id: string, action: Parameters<typeof can>[1]) {
    const event = await findEvent(db, id);
    if (!event) throw new ApiError('NOT_FOUND');
    const resource = await eventResource(db, event, userId);
    if (!can({ userId }, 'event.view', resource)) throw new ApiError('NOT_FOUND');
    if (!can({ userId }, action, resource)) throw new ApiError('FORBIDDEN');
    return event;
  }

  function timing(
    venue: Venue,
    body: { startsAtLocal?: string; endsAtLocal?: string | null },
    current?: Event,
  ) {
    const startsAt = body.startsAtLocal
      ? localToUtc(body.startsAtLocal, venue.timezone)
      : current!.startsAt;
    const endsAt =
      body.endsAtLocal === undefined
        ? (current?.endsAt ?? null)
        : body.endsAtLocal === null
          ? null
          : localToUtc(body.endsAtLocal, venue.timezone);
    if (endsAt && endsAt <= startsAt) {
      throw new ApiError('VALIDATION', 'Окончание должно быть позже начала', {
        field: 'endsAtLocal',
      });
    }
    return { startsAt, endsAt };
  }

  // --- События ---

  app.get('/events', async (req): Promise<EventSummary[]> => {
    const q = EventsQuery.parse(req.query);
    const rows = await listOpenEvents(db, {
      cityId: q.city,
      from: q.from ? new Date(q.from) : new Date(),
      to: q.to ? new Date(q.to) : undefined,
      format: q.format,
    });
    return rows.map(toEventSummary);
  });

  app.get('/me/events', async (req): Promise<EventSummary[]> => {
    const { when } = WhenQuery.parse(req.query);
    const rows = await listOrganizerEvents(db, req.user.sub, when, new Date());
    const awaiting = await countParticipationsByEvent(
      db,
      rows.map((r) => r.event.id),
      ['pending', 'counter_proposed'],
    );
    return rows.map((r) => ({
      ...toEventSummary(r),
      awaitingCount: awaiting.get(r.event.id) ?? 0,
    }));
  });

  /** «Карта»: все опубликованные события города на дату и их составы. */
  app.get('/map', async (req): Promise<MapEvent[]> => {
    const q = MapQuery.parse(req.query);
    const rows = await listEventsOnDate(db, { cityId: q.city, date: q.date });
    const accepted = await listAcceptedForEvents(
      db,
      rows.filter((r) => r.event.showLineup).map((r) => r.event.id),
    );
    const comedians = new Map(
      (
        await findComedians(
          db,
          accepted.map((a) => a.comedianId),
        )
      ).map((c) => [c.userId, c]),
    );
    return rows.map((r) => ({
      ...toEventSummary(r),
      lineup: r.event.showLineup
        ? accepted
            .filter((a) => a.eventId === r.event.id && a.position !== null)
            .sort((a, b) => a.position! - b.position!)
            .map((a) => {
              const c = comedians.get(a.comedianId);
              return {
                position: a.position!,
                comedianId: a.comedianId,
                stageName: c?.stageName ?? '—',
                photoUrl: c ? toComedianBrief(storage, c).photoUrl : null,
              };
            })
        : null,
    }));
  });

  app.get('/me/badges', async (req): Promise<Badges> => {
    const [counts, user] = await Promise.all([
      countBadges(db, req.user.sub, new Date()),
      findUserById(db, req.user.sub),
    ]);
    return {
      ...counts,
      admin: user?.isAdmin ? await countPendingVenues(db) : 0,
      venueRequests: await countPendingAccessRequests(db, req.user.sub),
    };
  });

  app.post('/events', async (req, reply): Promise<EventDetails> => {
    const body = EventInput.parse(req.body);
    await requireRole(req.user.sub, 'organizer');
    const venue = await requireUsableVenue(req.user.sub, body.venueId);
    const { startsAt, endsAt } = timing(venue, body);
    const fields = {
      slotsCount: body.slotsCount,
      setMinutes: body.setMinutes,
      gapMinutes: body.gapMinutes,
    };
    const event = await createEvent(db, {
      organizerId: req.user.sub,
      venueId: venue.id,
      title: body.title,
      format: body.format,
      formatNote: body.formatNote ?? null,
      languages: body.languages,
      startsAt,
      endsAt,
      windowEndsAt: windowEnd({ startsAt, endsAt, ...fields }),
      ...fields,
      conditions: body.conditions,
      recruitmentOpen: body.recruitmentOpen,
      showLineup: body.showLineup,
      status: body.status,
      recruitmentLinkToken: newLinkToken(),
    });
    reply.status(201);
    return loadEventDetails(db, req.user.sub, event.id);
  });

  app.get('/events/:id', async (req): Promise<EventDetails> => {
    const { id } = IdParams.parse(req.params);
    return loadEventDetails(db, req.user.sub, id);
  });

  app.get('/events/by-link/:token', async (req): Promise<EventDetails> => {
    const { token } = TokenParams.parse(req.params);
    const event = await findEventByLinkToken(db, token);
    if (!event) throw new ApiError('NOT_FOUND');
    return loadEventDetails(db, req.user.sub, event.id, { viaLink: true });
  });

  app.patch('/events/:id', async (req): Promise<EventDetails> => {
    const { id } = IdParams.parse(req.params);
    const body = EventPatch.parse(req.body);
    await db.transaction(async (tx) => {
      const event = await lockEvent(tx, id);
      if (!event) throw new ApiError('NOT_FOUND');
      if (
        !can({ userId: req.user.sub }, 'event.edit', await eventResource(tx, event, req.user.sub))
      ) {
        throw new ApiError(event.organizerId === req.user.sub ? 'FORBIDDEN' : 'NOT_FOUND');
      }
      if (event.status === 'cancelled') {
        throw new ApiError('INVALID_TRANSITION', 'Событие отменено');
      }
      const venue = await requireUsableVenue(
        req.user.sub,
        body.venueId ?? event.venueId,
        event.venueId,
      );
      const { startsAt, endsAt } = timing(venue, body, event);
      const slotsCount = body.slotsCount ?? event.slotsCount;
      const accepted = (
        await tx.query.participations.findMany({
          where: (p, { and, eq }) => and(eq(p.eventId, id), eq(p.status, 'accepted')),
        })
      ).length;
      if (slotsCount < accepted) {
        throw new ApiError('VALIDATION', `В составе уже ${accepted} — уменьшить нельзя`, {
          field: 'slotsCount',
        });
      }
      const fields = {
        slotsCount,
        setMinutes: body.setMinutes ?? event.setMinutes,
        gapMinutes: body.gapMinutes ?? event.gapMinutes,
      };
      await updateEvent(tx, id, {
        venueId: venue.id,
        title: body.title,
        format: body.format,
        formatNote: body.formatNote,
        languages: body.languages,
        startsAt,
        endsAt,
        windowEndsAt: windowEnd({ startsAt, endsAt, ...fields }),
        ...fields,
        conditions: body.conditions,
        recruitmentOpen: body.recruitmentOpen,
        showLineup: body.showLineup,
        status: body.status,
      });
      const now = new Date();
      await rescheduleForEvent(tx, id, now);
      if (startsAt.getTime() !== event.startsAt.getTime() || venue.id !== event.venueId) {
        await notifyEventParticipants(tx, event, 'event_changed', now);
      }
      // TODO(spec): ТЗ §6.1 — после переноса заново проверить пересечения у состава и
      // уведомить организатора о новых. Пока организатор видит их только в составе.
    });
    await onEventChanged(id);
    return loadEventDetails(db, req.user.sub, id);
  });

  app.post('/events/:id/cancel', async (req): Promise<EventDetails> => {
    const { id } = IdParams.parse(req.params);
    const event = await eventFor(req.user.sub, id, 'event.edit');
    if (event.status !== 'cancelled') {
      await db.transaction(async (tx) => {
        await updateEvent(tx, id, { status: 'cancelled' });
        await notifyEventParticipants(tx, event, 'event_cancelled', new Date());
      });
    }
    await onEventChanged(id);
    return loadEventDetails(db, req.user.sub, id);
  });

  app.post('/events/:id/duplicate', async (req, reply): Promise<EventDetails> => {
    const { id } = IdParams.parse(req.params);
    const body = DuplicateRequest.parse(req.body ?? {});
    const src = await eventFor(req.user.sub, id, 'event.edit');
    const venue = await requireUsableVenue(req.user.sub, src.venueId);
    // По умолчанию — через неделю в то же местное время.
    const startsAt = body.startsAtLocal
      ? localToUtc(body.startsAtLocal, venue.timezone)
      : shiftLocalDays(src.startsAt, 7, venue.timezone);
    const shift = startsAt.getTime() - src.startsAt.getTime();
    const endsAt = src.endsAt ? new Date(src.endsAt.getTime() + shift) : null;
    const copy = await createEvent(db, {
      organizerId: req.user.sub,
      venueId: src.venueId,
      title: src.title,
      format: src.format,
      formatNote: src.formatNote,
      languages: src.languages,
      startsAt,
      endsAt,
      windowEndsAt: eventWindow({ ...src, startsAt, endsAt }).end,
      slotsCount: src.slotsCount,
      setMinutes: src.setMinutes,
      gapMinutes: src.gapMinutes,
      conditions: src.conditions,
      recruitmentOpen: src.recruitmentOpen,
      showLineup: src.showLineup,
      status: 'draft',
      recruitmentLinkToken: newLinkToken(),
    });
    reply.status(201);
    return loadEventDetails(db, req.user.sub, copy.id);
  });

  app.post('/events/:id/link/rotate', async (req): Promise<EventDetails> => {
    const { id } = IdParams.parse(req.params);
    await eventFor(req.user.sub, id, 'event.edit');
    await updateEvent(db, id, { recruitmentLinkToken: newLinkToken() });
    return loadEventDetails(db, req.user.sub, id);
  });

  // --- Набор ---

  app.post('/events/:id/applications', async (req, reply): Promise<MyParticipation> => {
    const { id } = IdParams.parse(req.params);
    const body = ApplicationRequest.parse(req.body ?? {});
    const userId = req.user.sub;
    await requireRole(userId, 'comedian');
    const [profile] = await findComedians(db, [userId]);
    if (!profile) throw new ApiError('VALIDATION', 'Сначала заполните профиль комика');

    const participation = await db.transaction(async (tx) => {
      const event = await lockEvent(tx, id);
      if (!event) throw new ApiError('NOT_FOUND');
      const viaLink = !!body.token && body.token === event.recruitmentLinkToken;
      const resource = await eventResource(tx, event, userId, { viaLink });
      if (!can({ userId }, 'event.view', resource)) throw new ApiError('NOT_FOUND');
      if (!can({ userId }, 'event.apply', resource)) throw new ApiError('INVALID_TRANSITION');

      const source = viaLink && !event.recruitmentOpen ? 'link' : 'application';
      const { participation: p, previousStatus } = await upsertParticipation(tx, {
        eventId: id,
        comedianId: userId,
        source,
        status: initialStatus(source),
        invitedBy: null,
        message: body.message ?? null,
        isUrgent: false,
      });
      await recordParticipationEvent(tx, {
        participationId: p.id,
        actorId: userId,
        fromStatus: previousStatus,
        toStatus: p.status,
        payload: { action: 'apply', source },
      });
      await notifyTransition(
        tx,
        { participation: p, event, from: previousStatus, action: 'apply', actor: 'comedian' },
        new Date(),
      );
      return p;
    });
    reply.status(201);
    return toMyParticipation(participation);
  });

  app.post('/events/:id/invitations', async (req): Promise<InvitationsResponse> => {
    const { id } = IdParams.parse(req.params);
    const body = InvitationsRequest.parse(req.body);
    const userId = req.user.sub;
    const ids = [...new Set(body.comedianIds)];

    const result = await db.transaction(async (tx) => {
      const event = await lockEvent(tx, id);
      if (!event) throw new ApiError('NOT_FOUND');
      if (!can({ userId }, 'comedians.invite', await eventResource(tx, event, userId))) {
        throw new ApiError(event.organizerId === userId ? 'FORBIDDEN' : 'NOT_FOUND');
      }
      if (event.status === 'cancelled' || event.status === 'finished') {
        throw new ApiError('INVALID_TRANSITION', 'Событие завершено или отменено');
      }
      const known = new Set((await findComedians(tx, ids)).map((c) => c.userId));
      const invited: string[] = [];
      const autoAccepted: string[] = [];
      const venue = await requireVenue(event.venueId);
      const skipped: string[] = [];
      for (const comedianId of ids) {
        const existing = await findUserParticipation(tx, id, comedianId);
        // Организатор может позвать и себя: он же выступает на своём событии.
        if (!known.has(comedianId) || (existing && isActive(existing.status))) {
          skipped.push(comedianId);
          continue;
        }
        const { participation: p, previousStatus } = await upsertParticipation(tx, {
          eventId: id,
          comedianId,
          source: 'invitation',
          status: initialStatus('invitation'),
          invitedBy: userId,
          message: body.message ?? null,
          isUrgent: false,
        });
        await recordParticipationEvent(tx, {
          participationId: p.id,
          actorId: userId,
          fromStatus: previousStatus,
          toStatus: p.status,
          payload: { action: 'invite' },
        });
        const now = new Date();
        const auto = await tryAutoAccept(tx, p, event, venue.timezone);
        if (auto.accepted) {
          await enqueueNow(
            tx,
            [
              {
                userId: comedianId,
                kind: 'invitation_auto_accepted',
                participationId: p.id,
                eventId: id,
              },
            ],
            now,
          );
          await rescheduleForParticipation(tx, p.id, now);
          autoAccepted.push(comedianId);
        } else {
          // В приглашении комику — почему не сработало автопринятие.
          await notifyTransition(
            tx,
            {
              participation: p,
              event,
              from: previousStatus,
              action: 'invite',
              actor: 'organizer',
              payload: auto.reason ? { autoAcceptReason: auto.reason } : undefined,
            },
            now,
          );
        }
        invited.push(comedianId);
      }
      return { invited, skipped, autoAccepted };
    });
    if (result.autoAccepted.length) await onEventChanged(id);
    return result;
  });

  app.get('/events/:id/lineup', async (req): Promise<Lineup> => {
    const { id } = IdParams.parse(req.params);
    const row = await findEventWithRefs(db, id);
    if (!row) throw new ApiError('NOT_FOUND');
    const resource = await eventResource(db, row.event, req.user.sub);
    // Полный состав с заявками — организатору и штату.
    if (row.event.organizerId !== req.user.sub && !resource.staff) throw new ApiError('NOT_FOUND');
    return loadLineup(db, storage, row.event, row.venue.timezone);
  });

  app.post('/participations/:id/actions', async (req): Promise<MyParticipation> => {
    const { id } = IdParams.parse(req.params);
    const body = ParticipationActionRequest.parse(req.body);
    const updated = await applyParticipationAction(db, req.user.sub, id, body);
    // Состав мог заполниться или освободиться — пометка «Набор закрыт» в анонсах.
    await onEventChanged(updated.eventId);
    return toMyParticipation(updated);
  });

  // --- Входящие комика ---

  app.get('/me/inbox', async (req): Promise<Inbox> => {
    const userId = req.user.sub;
    const rows = await listComedianParticipations(
      db,
      userId,
      ['invited', 'counter_proposed', 'pending', 'accepted', 'reserve', 'rejected', 'declined'],
      new Date(),
    );
    const item = (r: (typeof rows)[number]) => ({
      participation: toMyParticipation(r.participation),
      event: toEventSummary(r),
    });
    // Срочный вызов из резерва — тоже приглашение, ждущее ответа.
    const awaiting = (r: (typeof rows)[number]) =>
      (r.participation.source === 'invitation' &&
        ['invited', 'counter_proposed'].includes(r.participation.status)) ||
      (r.participation.isUrgent && r.participation.status === 'reserve');
    return {
      invitations: rows.filter(awaiting).map(item),
      // Всё остальное, включая принятые приглашения и резерв: иначе комик теряет событие из виду.
      // Приглашения, от которых комик сам отказался, не показываем.
      applications: rows
        .filter(
          (r) =>
            !awaiting(r) &&
            !(r.participation.source === 'invitation' && r.participation.status === 'declined'),
        )
        .map(item),
    };
  });

  // --- Поиск комиков ---

  app.get('/comedians', async (req): Promise<ComedianSearchItem[]> => {
    const q = ComediansQuery.parse(req.query);
    await requireRole(req.user.sub, 'organizer');
    const user = (await findUserById(db, req.user.sub))!;
    const today = utcToLocal(new Date(), user.timezone).slice(0, 10);
    const event = q.freeAtEvent
      ? await eventFor(req.user.sub, q.freeAtEvent, 'comedians.invite')
      : null;
    // На событие важен город в день события, поэтому его дата заменяет выбор даты.
    const date = event
      ? utcToLocal(event.startsAt, (await requireVenue(event.venueId)).timezone).slice(0, 10)
      : q.date;
    let rows = await searchComedians(db, {
      text: q.q,
      cityId: q.city,
      limit: q.freeAtEvent ? 200 : COMEDIAN_SEARCH_LIMIT,
      date,
      today,
    });
    if (event) {
      const window = eventWindow(event);
      const free = await Promise.all(
        rows.map(async (c) => (await scheduleConflicts(db, c, event.id, window)).length === 0),
      );
      rows = rows.filter((_, i) => free[i]).slice(0, COMEDIAN_SEARCH_LIMIT);
    }
    const trips = await listTripsForSearch(
      db,
      rows.map((c) => c.userId),
      { cityId: q.city, date, today },
    );
    return rows.map((c) => {
      const trip = trips.find((x) => x.comedianId === c.userId);
      return {
        ...toComedianBrief(storage, c),
        cityId: c.cityId,
        trip: trip
          ? { id: trip.id, cityId: trip.cityId, startsOn: trip.startsOn, endsOn: trip.endsOn }
          : null,
      };
    });
  });

  // Профиль комика видят все: он открывается из состава на «Карте». Контакт — только организаторам.
  app.get('/comedians/:id', async (req): Promise<ComedianCard> => {
    const { id } = IdParams.parse(req.params);
    const isOrganizer = (await getUserRoles(db, req.user.sub)).includes('organizer');
    const [c] = await findComedians(db, [id]);
    if (!c) throw new ApiError('NOT_FOUND');
    const [photos, gigsCount] = await Promise.all([
      listPhotos(db, id),
      countPastGigs(db, id, new Date()),
    ]);
    return {
      id: c.userId,
      stageName: c.stageName,
      cityId: c.cityId,
      bio: c.bio,
      links: c.links,
      photos: photos.map((p) => toPhoto(storage, p)),
      gigsCount,
      ...toExperience(c),
      contact: isOrganizer ? c.contact : null,
    };
  });
};
