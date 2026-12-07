import type {
  AdminPerson,
  ApiErrorBody,
  AuthConfigResponse,
  AuthResponse,
  AutoAcceptRule,
  AutoAcceptRuleInput,
  Badges,
  BusySlotInput,
  CalendarBusy,
  CalendarFeed,
  GoogleCalendarSettings,
  GoogleCalendarStatus,
  CalendarResponse,
  BroadcastResponse,
  City,
  ComedianSearchItem,
  ComedianCard,
  ComedianProfileInput,
  ComediansQuery,
  DevAuthRequest,
  ErrorCode,
  EventDetails,
  EventPost,
  EventFormat,
  EventInput,
  EventPatch,
  EventSummary,
  HostCandidate,
  HostingItem,
  Inbox,
  InvitationsResponse,
  Lineup,
  MapEvent,
  Me,
  MyParticipation,
  OrganizerCandidate,
  OwnedVenue,
  PendingVenue,
  RepresentativeCandidate,
  VenueAccessResult,
  VenueOwnerItem,
  VenueReviewResult,
  ParticipationActionRequest,
  PublishPostsResponse,
  StaffPermissionsRequest,
  StaffStatus,
  TelegramChatView,
  OrganizerProfileInput,
  PatchMeRequest,
  Photo,
  UserRole,
  Venue,
  VenueInput,
  VenueListItem,
  VenuePatch,
} from '@standup/shared';
import { ru } from '@standup/shared';

/** Где искать: город или, если пусто, везде. */
export type SearchArea = { city?: number };

const BASE = '/api/v1';
let token: string | null = null;

export function setToken(value: string | null) {
  token = value;
}

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  const isForm = body instanceof FormData;
  if (body !== undefined && !isForm) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;

  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
    });
  } catch {
    // Нет сети или сервер недоступен — понятное сообщение вместо «Failed to fetch».
    throw new ApiRequestError(0, 'INTERNAL', ru.errors.NETWORK);
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as ApiErrorBody | null;
    const code = err?.error.code ?? 'INTERNAL';
    throw new ApiRequestError(
      res.status,
      code,
      err?.error.message ?? ru.errors[code],
      err?.error.details,
    );
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  authConfig: () => request<AuthConfigResponse>('GET', '/auth/config'),
  authTelegram: (initData: string) => request<AuthResponse>('POST', '/auth/telegram', { initData }),
  authDev: (body: DevAuthRequest) => request<AuthResponse>('POST', '/auth/dev', body),
  me: () => request<Me>('GET', '/me'),
  deleteMe: () => request<void>('DELETE', '/me'),
  patchMe: (body: PatchMeRequest) => request<Me>('PATCH', '/me', body),
  putRoles: (roles: UserRole[]) => request<Me>('PUT', '/me/roles', { roles }),
  putComedianProfile: (body: ComedianProfileInput) =>
    request<Me>('PUT', '/me/comedian-profile', body),
  putOrganizerProfile: (body: OrganizerProfileInput) =>
    request<Me>('PUT', '/me/organizer-profile', body),
  uploadPhoto: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<Photo>('POST', '/me/photos', form);
  },
  deletePhoto: (id: string) => request<void>('DELETE', `/me/photos/${id}`),
  cities: () => request<City[]>('GET', '/cities'),
  venues: (cityId: number) => request<VenueListItem[]>('GET', `/venues?city=${cityId}`),
  createVenue: (body: VenueInput) => request<Venue>('POST', '/venues', body),
  patchVenue: (id: string, body: VenuePatch) => request<Venue>('PATCH', `/venues/${id}`, body),
  uploadVenueLogo: (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<Venue>('PUT', `/venues/${id}/logo`, form);
  },
  deleteVenueLogo: (id: string) => request<Venue>('DELETE', `/venues/${id}/logo`),
  addVenuePhoto: (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<Venue>('POST', `/venues/${id}/photos`, form);
  },
  deleteVenuePhoto: (id: string, photoId: string) =>
    request<Venue>('DELETE', `/venues/${id}/photos/${photoId}`),
  map: (q: { city?: number; date: string }) => request<MapEvent[]>('GET', `/map?${query(q)}`),
  badges: () => request<Badges>('GET', '/me/badges'),
  adminVenues: () => request<PendingVenue[]>('GET', '/admin/venues'),
  approveVenue: (id: string) => request<VenueReviewResult>('POST', `/admin/venues/${id}/approve`),
  rejectVenue: (id: string, reason: string | null) =>
    request<VenueReviewResult>('POST', `/admin/venues/${id}/reject`, { reason }),
  admins: () => request<AdminPerson[]>('GET', '/admin/admins'),
  searchUsers: (q: string) =>
    request<AdminPerson[]>('GET', `/admin/users?q=${encodeURIComponent(q)}`),
  grantAdmin: (id: string) => request<void>('PUT', `/admin/admins/${id}`),
  assignVenueOwner: (venueId: string, userId: string) =>
    request<Venue>('PUT', `/admin/venues/${venueId}/owner`, { userId }),
  removeVenueOwner: (venueId: string) => request<void>('DELETE', `/admin/venues/${venueId}/owner`),
  venueOwners: () => request<VenueOwnerItem[]>('GET', '/admin/venue-owners'),

  // Кабинет владельца площадки и запрос доступа организатором.
  ownedVenues: () => request<OwnedVenue[]>('GET', '/me/venues/owned'),
  venueCandidates: (q: string) =>
    request<RepresentativeCandidate[]>('GET', `/me/venues/candidates?q=${encodeURIComponent(q)}`),
  addRepresentative: (venueId: string, userId: string) =>
    request<OwnedVenue[]>('PUT', `/venues/${venueId}/representatives/${userId}`),
  removeRepresentative: (venueId: string, userId: string) =>
    request<OwnedVenue[]>('DELETE', `/venues/${venueId}/representatives/${userId}`),
  requestVenueAccess: (venueId: string) =>
    request<VenueAccessResult>('POST', `/venues/${venueId}/access-request`),
  cancelVenueAccess: (venueId: string) =>
    request<VenueAccessResult>('DELETE', `/venues/${venueId}/access-request`),
  revokeAdmin: (id: string) => request<void>('DELETE', `/admin/admins/${id}`),
  grantManage: (id: string) => request<void>('PUT', `/admin/admins/${id}/manage`),
  revokeManage: (id: string) => request<void>('DELETE', `/admin/admins/${id}/manage`),

  openEvents: (q: SearchArea & { from?: string; format?: EventFormat }) =>
    request<EventSummary[]>('GET', `/events?${query(q)}`),
  myEvents: (when: 'upcoming' | 'past') =>
    request<EventSummary[]>('GET', `/me/events?when=${when}`),
  event: (id: string) => request<EventDetails>('GET', `/events/${id}`),
  eventByLink: (token: string) =>
    request<EventDetails>('GET', `/events/by-link/${encodeURIComponent(token)}`),
  createEvent: (body: EventInput) => request<EventDetails>('POST', '/events', body),
  updateEvent: (id: string, body: EventPatch) =>
    request<EventDetails>('PATCH', `/events/${id}`, body),
  cancelEvent: (id: string) => request<EventDetails>('POST', `/events/${id}/cancel`, {}),
  duplicateEvent: (id: string) => request<EventDetails>('POST', `/events/${id}/duplicate`, {}),
  apply: (id: string, body: { token?: string; message?: string }) =>
    request<MyParticipation>('POST', `/events/${id}/applications`, body),
  invite: (id: string, comedianIds: string[]) =>
    request<InvitationsResponse>('POST', `/events/${id}/invitations`, { comedianIds }),
  lineup: (id: string) => request<Lineup>('GET', `/events/${id}/lineup`),
  participationAction: (id: string, body: ParticipationActionRequest) =>
    request<MyParticipation>('POST', `/participations/${id}/actions`, body),
  inbox: () => request<Inbox>('GET', '/me/inbox'),
  comedians: (q: ComediansQuery) => request<ComedianSearchItem[]>('GET', `/comedians?${query(q)}`),
  comedian: (id: string) => request<ComedianCard>('GET', `/comedians/${id}`),

  reorder: (id: string, order: string[], version: number) =>
    request<Lineup>('PATCH', `/events/${id}/lineup/order`, { order, version }),
  attendance: (participationId: string, value: 'unknown' | 'present' | 'absent') =>
    request<MyParticipation>('POST', `/participations/${participationId}/attendance`, { value }),
  replacement: (id: string, participationId: string, reserveIds: string[]) =>
    request<Lineup>('POST', `/events/${id}/replacement`, { participationId, reserveIds }),
  broadcast: (id: string, text: string) =>
    request<BroadcastResponse>('POST', `/events/${id}/broadcast`, { text }),
  dayConfirmation: (participationId: string, value: 'confirmed' | 'declined') =>
    request<MyParticipation>('POST', `/participations/${participationId}/day-confirmation`, {
      value,
    }),
  posterText: (id: string) => request<{ text: string }>('GET', `/events/${id}/poster-text`),
  hosts: (q: string) => request<HostCandidate[]>('GET', `/hosts?${query({ q })}`),
  putStaff: (id: string, userId: string, permissions: StaffPermissionsRequest['permissions']) =>
    request<Lineup>('PUT', `/events/${id}/staff/${userId}`, { permissions }),
  deleteStaff: (id: string, userId: string) =>
    request<Lineup>('DELETE', `/events/${id}/staff/${userId}`),
  hosting: () => request<HostingItem[]>('GET', '/me/hosting'),
  answerHosting: (eventId: string, value: 'accepted' | 'declined') =>
    request<{ status: StaffStatus }>('POST', `/events/${eventId}/hosting`, { value }),

  calendar: (from: string, to: string) =>
    request<CalendarResponse>('GET', `/me/calendar?${query({ from, to })}`),
  addBusy: (body: BusySlotInput) => request<CalendarBusy>('POST', '/me/busy-slots', body),
  updateBusy: (id: string, body: BusySlotInput) =>
    request<CalendarBusy>('PUT', `/me/busy-slots/${id}`, body),
  deleteBusy: (id: string) => request<void>('DELETE', `/me/busy-slots/${id}`),
  rules: () => request<AutoAcceptRule[]>('GET', '/me/auto-accept-rules'),
  putRule: (organizerId: string, body: AutoAcceptRuleInput) =>
    request<AutoAcceptRule[]>('PUT', `/me/auto-accept-rules/${organizerId}`, body),
  deleteRule: (organizerId: string) =>
    request<AutoAcceptRule[]>('DELETE', `/me/auto-accept-rules/${organizerId}`),
  organizers: (q: string) => request<OrganizerCandidate[]>('GET', `/organizers?${query({ q })}`),
  calendarFeed: () => request<CalendarFeed>('GET', '/me/calendar-feed'),
  rotateCalendarFeed: () => request<CalendarFeed>('POST', '/me/calendar-feed/rotate', {}),
  google: () => request<GoogleCalendarStatus>('GET', '/me/google'),
  putGoogle: (body: GoogleCalendarSettings) =>
    request<GoogleCalendarStatus>('PUT', '/me/google', body),
  disconnectGoogle: () => request<GoogleCalendarStatus>('DELETE', '/me/google'),
  myChats: () => request<TelegramChatView[]>('GET', '/me/chats'),
  eventPosts: (id: string) => request<EventPost[]>('GET', `/events/${id}/posts`),
  publishPosts: (id: string, chatIds: string[]) =>
    request<PublishPostsResponse>('POST', `/events/${id}/posts`, { chatIds }),
};

function query(params: object): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  }
  return q.toString();
}
