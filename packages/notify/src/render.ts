// Текст сообщения собирается в момент отправки из актуальных данных:
// если повод исчез (подтвердил, событие отменено), уведомление пропускается.
import {
  and,
  eq,
  schema,
  type DbOrTx,
  type Event,
  type Participation,
  type ScheduledNotification,
  type User,
  type Venue,
} from '@standup/db';
import { computeSlotWindows, isActive, localDate } from '@standup/domain';
import { ru } from '@standup/shared';
import { dateTime, time } from './format';
import { appLink, type LinkConfig } from './links';
import type { InlineButton, OutgoingMessage } from './sender';

const {
  participations,
  events,
  eventStaff,
  venues,
  cities,
  comedianProfiles,
  organizerProfiles,
  users,
  venueRepresentatives,
} = schema;
const t = ru.notify;

export type Rendered =
  { message: OutgoingMessage; payload?: Record<string, unknown> } | { skip: string };

interface Gig {
  p: Participation;
  event: Event;
  venue: Venue;
}

async function loadGig(db: DbOrTx, participationId: string): Promise<Gig | undefined> {
  const [row] = await db
    .select({ p: participations, event: events, venue: venues })
    .from(participations)
    .innerJoin(events, eq(events.id, participations.eventId))
    .innerJoin(venues, eq(venues.id, events.venueId))
    .where(eq(participations.id, participationId));
  return row;
}

async function loadEvent(db: DbOrTx, eventId: string) {
  const [row] = await db
    .select({ event: events, venue: venues })
    .from(events)
    .innerJoin(venues, eq(venues.id, events.venueId))
    .where(eq(events.id, eventId));
  return row;
}

/** Строка о выступлении: название, площадка, время, номер и примерный выход. */
export async function gigLine(db: DbOrTx, g: Gig): Promise<string> {
  const tz = g.venue.timezone;
  let stage: string | null = null;
  if (g.p.status === 'accepted' && g.p.position !== null) {
    const lineup = await db
      .select({
        id: participations.id,
        position: participations.position,
        setMinutesOverride: participations.setMinutesOverride,
      })
      .from(participations)
      .where(and(eq(participations.eventId, g.event.id), eq(participations.status, 'accepted')));
    const w = computeSlotWindows(g.event, lineup).get(g.p.id);
    if (w) stage = time(w.start, tz);
  }
  return t.gig(
    g.event.title,
    g.venue.name,
    dateTime(g.event.startsAt, tz),
    g.p.status === 'accepted' ? g.p.position : null,
    stage,
  );
}

function eventLine(e: { event: Event; venue: Venue }) {
  return `🎤 ${e.event.title} — ${e.venue.name}, ${e.venue.address}\n${dateTime(e.event.startsAt, e.venue.timezone)}`;
}

async function comedianName(db: DbOrTx, userId: string) {
  const [row] = await db
    .select({
      name: comedianProfiles.stageName,
      contact: comedianProfiles.contact,
      first: users.firstName,
    })
    .from(users)
    .leftJoin(comedianProfiles, eq(comedianProfiles.userId, users.id))
    .where(eq(users.id, userId));
  return { name: row?.name ?? row?.first ?? '—', contact: row?.contact ?? '—' };
}

async function organizerName(db: DbOrTx, userId: string) {
  const [row] = await db
    .select({
      name: organizerProfiles.displayName,
      project: organizerProfiles.projectName,
      first: users.firstName,
    })
    .from(users)
    .leftJoin(organizerProfiles, eq(organizerProfiles.userId, users.id))
    .where(eq(users.id, userId));
  const name = row?.name ?? row?.first ?? '—';
  return row?.project ? `${name} (${row.project})` : name;
}

function openButton(links: LinkConfig, startParam: string): InlineButton[] {
  const url = appLink(links, startParam);
  return url ? [{ text: t.open, url }] : [];
}

/** Кнопка на экран управления событием (организатору). */
function manageButton(links: LinkConfig, eventId: string): InlineButton[] {
  const url = appLink(links, `m_${eventId}`);
  return url ? [{ text: t.openLineup, url }] : [];
}

/** Кто ответил на приглашение вести (host_answered). */
const hostId = (n: ScheduledNotification) => String(n.payload.hostId ?? '');

async function userName(db: DbOrTx, userId: string) {
  const [row] = await db
    .select({ first: users.firstName, last: users.lastName, username: users.telegramUsername })
    .from(users)
    .where(eq(users.id, userId));
  if (!row) return '—';
  const name = [row.first, row.last].filter(Boolean).join(' ');
  return row.username ? `${name} (@${row.username})` : name;
}

const ended = (e: Event) => e.status === 'cancelled' || e.status === 'finished';

/** Все принятые выступления пользователя в его календарный день `date`. */
export async function gigsOnDate(db: DbOrTx, user: User, date: string): Promise<Gig[]> {
  const rows = await db
    .select({ p: participations, event: events, venue: venues })
    .from(participations)
    .innerJoin(events, eq(events.id, participations.eventId))
    .innerJoin(venues, eq(venues.id, events.venueId))
    .where(and(eq(participations.comedianId, user.id), eq(participations.status, 'accepted')));
  return rows
    .filter((r) => !ended(r.event) && localDate(r.event.startsAt, user.timezone) === date)
    .sort((a, b) => a.event.startsAt.getTime() - b.event.startsAt.getTime());
}

/** Дайджест на день: выступления и кнопки подтверждения (по одной паре на выступление). */
export async function renderDigest(
  db: DbOrTx,
  user: User,
  date: string,
  opts: { repeat: boolean },
): Promise<Rendered> {
  let gigs = await gigsOnDate(db, user, date);
  if (opts.repeat) gigs = gigs.filter((g) => g.p.dayConfirmation === 'none');
  if (gigs.length === 0) return { skip: opts.repeat ? 'all_confirmed' : 'no_gigs' };

  const lines = await Promise.all(gigs.map((g) => gigLine(db, g)));
  const buttons: InlineButton[][] = gigs
    .filter((g) => g.p.dayConfirmation === 'none')
    .map((g) =>
      gigs.length === 1
        ? [
            { text: t.confirm, callbackData: `dc:${g.p.id}:y` },
            { text: t.cantCome, callbackData: `dc:${g.p.id}:n` },
          ]
        : [
            { text: t.confirmOne(g.event.title), callbackData: `dc:${g.p.id}:y` },
            { text: t.cantComeOne(g.event.title), callbackData: `dc:${g.p.id}:n` },
          ],
    );
  const text = (opts.repeat ? t.digestRepeat : t.digest)(lines.join('\n\n'));
  return {
    message: { chatId: user.telegramId, text, buttons },
    payload: { participationIds: gigs.map((g) => g.p.id) },
  };
}

/**
 * Проверка площадок. Админам — новая площадка (пропускается, если её уже проверили);
 * автору — итог. Площадку при отказе могут удалить, поэтому итог берётся из payload.
 */
async function renderVenueReview(
  db: DbOrTx,
  n: ScheduledNotification,
  links: LinkConfig,
  msg: (text: string, buttons?: InlineButton[][]) => Rendered,
): Promise<Rendered> {
  const name = String(n.payload.name ?? '');
  if (n.kind === 'venue_approved') return msg(t.venueApproved(name));
  if (n.kind === 'venue_rejected') {
    const reason = typeof n.payload.reason === 'string' ? n.payload.reason : null;
    return msg(t.venueRejected(name, reason, n.payload.hidden === true));
  }
  const [row] = await db
    .select({ venue: venues, city: cities.name, username: users.telegramUsername })
    .from(venues)
    .innerJoin(cities, eq(cities.id, venues.cityId))
    .leftJoin(users, eq(users.id, venues.createdBy))
    .where(eq(venues.id, String(n.payload.venueId ?? '')));
  if (!row) return { skip: 'no_venue' };
  if (row.venue.status !== 'pending') return { skip: 'reviewed' };
  const author = row.venue.createdBy ? await organizerName(db, row.venue.createdBy) : '—';
  const url = appLink(links, 'a_venues');
  return msg(
    t.venueSubmitted(
      row.venue.name,
      row.city,
      row.venue.address,
      row.username ? `${author}, @${row.username}` : author,
    ),
    url ? [[{ text: t.openAdmin, url }]] : [],
  );
}

/** Владельцы площадок и представители: назначение, запрос доступа и ответ на него. */
async function renderVenueOwner(
  db: DbOrTx,
  n: ScheduledNotification,
  links: LinkConfig,
  msg: (text: string, buttons?: InlineButton[][]) => Rendered,
): Promise<Rendered> {
  const venueId = String(n.payload.venueId ?? '');
  const [venue] = await db.select().from(venues).where(eq(venues.id, venueId));
  if (!venue) return { skip: 'no_venue' };
  const myVenues = appLink(links, 'o_venues');
  const toCabinet = myVenues ? [[{ text: t.openMyVenues, url: myVenues }]] : [];
  const rep = async (userId: string) => {
    const [row] = await db
      .select({ status: venueRepresentatives.status })
      .from(venueRepresentatives)
      .where(
        and(eq(venueRepresentatives.venueId, venueId), eq(venueRepresentatives.userId, userId)),
      );
    return row?.status ?? null;
  };
  switch (n.kind) {
    case 'venue_owner_granted':
      if (venue.ownerId !== n.userId) return { skip: 'not_owner' };
      return msg(t.venueOwnerGranted(venue.name), toCabinet);
    case 'venue_access_requested': {
      // Пока сообщение ждало, владелец мог смениться или уже ответить.
      const organizerId = String(n.payload.userId ?? '');
      if (venue.ownerId !== n.userId) return { skip: 'not_owner' };
      if ((await rep(organizerId)) !== 'pending') return { skip: 'answered' };
      const [u] = await db
        .select({ username: users.telegramUsername })
        .from(users)
        .where(eq(users.id, organizerId));
      const name = await organizerName(db, organizerId);
      return msg(
        t.venueAccessRequested(u?.username ? `${name} (@${u.username})` : name, venue.name),
        toCabinet,
      );
    }
    case 'venue_access_granted':
      if ((await rep(n.userId)) !== 'approved') return { skip: 'changed' };
      return msg(t.venueAccessGranted(venue.name), [openButton(links, '')]);
    case 'venue_access_declined':
      return msg(t.venueAccessDeclined(venue.name));
    default:
      return msg(t.venueAccessRevoked(venue.name));
  }
}

export async function renderNotification(
  db: DbOrTx,
  n: ScheduledNotification,
  links: LinkConfig,
): Promise<Rendered> {
  const [user] = await db.select().from(users).where(eq(users.id, n.userId));
  if (!user) return { skip: 'no_user' };
  if (!user.botStarted || user.botBlocked) return { skip: 'bot_unavailable' };
  const chatId = user.telegramId;
  const msg = (text: string, buttons: InlineButton[][] = []): Rendered => ({
    message: { chatId, text, buttons: buttons.filter((r) => r.length > 0) },
  });

  if (n.kind === 'admin_granted') {
    // Пока сообщение ждало отправки, права могли забрать.
    if (!user.isAdmin) return { skip: 'not_admin' };
    const url = appLink(links, 'a_venues');
    return msg(
      t.adminGranted(n.payload.canManageAdmins === true),
      url ? [[{ text: t.openAdmin, url }]] : [],
    );
  }

  if (n.kind === 'venue_submitted' || n.kind === 'venue_approved' || n.kind === 'venue_rejected') {
    return renderVenueReview(db, n, links, msg);
  }

  if (
    n.kind === 'venue_owner_granted' ||
    n.kind === 'venue_access_requested' ||
    n.kind === 'venue_access_granted' ||
    n.kind === 'venue_access_declined' ||
    n.kind === 'venue_access_revoked'
  ) {
    return renderVenueOwner(db, n, links, msg);
  }

  if (n.kind === 'day_digest' || n.kind === 'day_digest_repeat') {
    return renderDigest(db, user, String(n.payload.date), {
      repeat: n.kind === 'day_digest_repeat',
    });
  }

  if (
    n.kind === 'broadcast' ||
    n.kind === 'new_application' ||
    n.kind === 'event_cancelled' ||
    n.kind === 'event_changed' ||
    n.kind === 'host_invitation' ||
    n.kind === 'host_answered' ||
    n.kind === 'event_chat_invite'
  ) {
    const e = n.eventId ? await loadEvent(db, n.eventId) : undefined;
    if (!e) return { skip: 'no_event' };
    const open = openButton(links, `e_${e.event.id}`);
    switch (n.kind) {
      case 'broadcast':
        return msg(
          ru.messages.broadcast(
            e.event.title,
            e.venue.name,
            dateTime(e.event.startsAt, e.venue.timezone),
            String(n.payload.text ?? ''),
          ),
          [open],
        );
      case 'host_invitation': {
        if (ended(e.event)) return { skip: 'event_ended' };
        const [staff] = await db
          .select({ status: eventStaff.status })
          .from(eventStaff)
          .where(and(eq(eventStaff.eventId, e.event.id), eq(eventStaff.userId, n.userId)));
        if (staff?.status !== 'invited') return { skip: 'answered' };
        return msg(t.hostInvitation(await organizerName(db, e.event.organizerId), eventLine(e)), [
          [
            { text: t.accept, callbackData: `hs:${e.event.id}:a` },
            { text: t.decline, callbackData: `hs:${e.event.id}:d` },
          ],
          open,
        ]);
      }
      case 'host_answered': {
        // Ответ ведущего организатору; если ведущего уже убрали или ответ поменялся — молчим.
        const [staff] = await db
          .select({ status: eventStaff.status })
          .from(eventStaff)
          .where(and(eq(eventStaff.eventId, e.event.id), eq(eventStaff.userId, hostId(n))));
        if (!staff || staff.status !== n.payload.answer) return { skip: 'changed' };
        const name = await userName(db, hostId(n));
        return msg(
          (staff.status === 'accepted' ? t.hostAccepted : t.hostDeclined)(name, eventLine(e)),
          [manageButton(links, e.event.id)],
        );
      }
      case 'event_cancelled':
        return msg(t.eventCancelled(eventLine(e)));
      case 'event_chat_invite':
        if (ended(e.event) || e.event.status === 'cancelled') return { skip: 'event_ended' };
        if (!e.event.chatInviteLink) return { skip: 'no_chat' };
        return msg(t.chatInvite(eventLine(e)), [
          [{ text: t.joinChat, url: e.event.chatInviteLink }],
          open,
        ]);
      case 'event_changed':
        if (ended(e.event)) return { skip: 'event_ended' };
        return msg(t.eventChanged(eventLine(e)), [open]);
      default: {
        const pending = await db
          .select({ id: participations.id })
          .from(participations)
          .where(and(eq(participations.eventId, e.event.id), eq(participations.status, 'pending')));
        if (pending.length === 0) return { skip: 'no_applications' };
        return msg(t.newApplications(pending.length, eventLine(e)), [open]);
      }
    }
  }

  const g = n.participationId ? await loadGig(db, n.participationId) : undefined;
  if (!g) return { skip: 'no_participation' };
  if (ended(g.event)) return { skip: 'event_ended' };
  const gig = await gigLine(db, g);
  const open = openButton(links, `e_${g.event.id}`);
  const p = g.p;

  switch (n.kind) {
    case 'unconfirmed_alert':
    case 'withdrawal_alert': {
      if (p.status !== 'accepted') return { skip: 'not_in_lineup' };
      if (n.kind === 'unconfirmed_alert' && p.dayConfirmation !== 'none')
        return { skip: 'answered' };
      const c = await comedianName(db, p.comedianId);
      const text = (n.kind === 'unconfirmed_alert' ? t.unconfirmed : t.withdrawal)(
        c.name,
        c.contact,
        gig,
      );
      return msg(text, [[{ text: t.callReserve, callbackData: `rr:${p.id}` }], open]);
    }
    case 'pre_show_reminder':
      if (p.status !== 'accepted' || p.dayConfirmation === 'declined')
        return { skip: 'not_in_lineup' };
      return msg(t.preShow(user.preShowMinutes ?? 30, gig), [open]);
    case 'invitation_received': {
      if (p.status !== 'invited') return { skip: 'answered' };
      const reason = n.payload.autoAcceptReason as string | undefined;
      const why = reason ? t.autoAcceptFailed(t.autoAcceptReasons[reason] ?? reason) : '';
      return msg(t.invitation(await organizerName(db, g.event.organizerId), gig, p.message) + why, [
        [
          { text: t.accept, callbackData: `iv:${p.id}:a` },
          { text: t.decline, callbackData: `iv:${p.id}:d` },
        ],
        open,
      ]);
    }
    case 'invitation_auto_accepted':
      if (p.status !== 'accepted') return { skip: 'not_in_lineup' };
      return msg(t.autoAccepted(gig), [open]);
    case 'replacement_request':
      if (p.status !== 'reserve' || !p.isUrgent) return { skip: 'answered' };
      return msg(
        ru.messages.replacement(
          g.event.title,
          dateTime(g.event.startsAt, g.venue.timezone),
          g.venue.name,
        ),
        [
          [
            { text: t.accept, callbackData: `iv:${p.id}:a` },
            { text: t.decline, callbackData: `iv:${p.id}:d` },
          ],
          open,
        ],
      );
    case 'application_accepted':
      return msg(t.applicationAccepted(gig), [open]);
    case 'application_rejected':
      return msg(t.applicationRejected(gig), [open]);
    case 'moved_to_reserve':
      return msg(t.movedToReserve(gig), [open]);
    case 'promoted_from_reserve':
      return msg(t.promoted(gig), [open]);
    case 'removed_from_lineup':
      return msg(t.removed(gig));
    case 'lineup_position_changed':
      if (p.status !== 'accepted') return { skip: 'not_in_lineup' };
      return msg(t.positionChanged(gig), [open]);
    case 'invitation_accepted':
    case 'invitation_declined': {
      const ok = n.kind === 'invitation_accepted' ? p.status === 'accepted' : !isActive(p.status);
      if (!ok) return { skip: 'changed' };
      const c = await comedianName(db, p.comedianId);
      return msg(
        (n.kind === 'invitation_accepted' ? t.invitationAccepted : t.invitationDeclined)(
          c.name,
          gig,
        ),
        [manageButton(links, g.event.id)],
      );
    }
    case 'counter_proposal_received': {
      if (p.status !== 'counter_proposed') return { skip: 'answered' };
      const c = await comedianName(db, p.comedianId);
      return msg(t.counterProposal(c.name, p.counterProposal ?? '', gig), [open]);
    }
    default:
      return { skip: `unknown_kind:${n.kind}` };
  }
}
