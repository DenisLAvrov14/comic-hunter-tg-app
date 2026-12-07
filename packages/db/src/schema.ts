import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

// Таблицы из раздела 3 ТЗ добавляются по этапам. Этап 2: справочники и профили.
// Этап 4: события, участия, история, штат, занятость.

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const userRoleEnum = pgEnum('user_role', ['comedian', 'organizer', 'host']);
// Дублирует countries из @standup/shared. Группировка по регионам — там же (regionOf).
export const countryEnum = pgEnum('country', [
  'RU',
  'KZ',
  'UZ',
  'KG',
  'TJ',
  'BY',
  'GE',
  'AM',
  'RS',
  'PL',
  'ES',
  'TR',
  'DE',
  'CZ',
  'NL',
]);
export const comedianCategoryEnum = pgEnum('comedian_category', ['newbie', 'experienced', 'media']);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  telegramId: bigint('telegram_id', { mode: 'number' }).notNull().unique(),
  telegramUsername: text('telegram_username'),
  firstName: text('first_name').notNull(),
  lastName: text('last_name'),
  languageCode: text('language_code'),
  // Берётся из города профиля при его сохранении; до этого — Москва.
  timezone: text('timezone').notNull().default('Europe/Moscow'),
  botStarted: boolean('bot_started').notNull().default(false),
  botBlocked: boolean('bot_blocked').notNull().default(false),
  // Настройки уведомлений (SPEC §6.4): время дайджеста по таймзоне пользователя
  // и напоминание за N минут до выхода (null — выключено).
  digestTime: text('digest_time').notNull().default('10:00'),
  preShowMinutes: integer('pre_show_minutes').default(30),
  // Аккаунт удалён (DELETE /me): персональные данные стёрты, строка оставлена для истории.
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  // Администратор: проверяет площадки.
  isAdmin: boolean('is_admin').notNull().default(false),
  // Может назначать и снимать админов (и давать это право другим). Только вместе с isAdmin.
  canManageAdmins: boolean('can_manage_admins').notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const userRoles = pgTable(
  'user_roles',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: userRoleEnum('role').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.role] })],
);

export const cities = pgTable(
  'cities',
  {
    id: integer('id').primaryKey().generatedByDefaultAsIdentity(),
    name: text('name').notNull(),
    country: countryEnum('country').notNull(),
    timezone: text('timezone').notNull(),
  },
  (t) => [uniqueIndex('cities_name_country_uq').on(t.name, t.country)],
);

// Дублирует linkTypes из @standup/shared: db не зависит от shared.
export type ProfileLinkType =
  'video' | 'telegram' | 'instagram' | 'youtube' | 'vk' | 'tiktok' | 'other';

export interface ProfileLink {
  type: ProfileLinkType;
  url: string;
}

export const comedianProfiles = pgTable(
  'comedian_profiles',
  {
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    stageName: text('stage_name').notNull(),
    cityId: integer('city_id')
      .notNull()
      .references(() => cities.id),
    // Категория (новичок/опытный/медийный) убрана из приложения 18 ноября; колонки
    // оставлены, чтобы не терять данные. Удалить отдельной миграцией, если не вернём.
    category: comedianCategoryEnum('category').notNull().default('newbie'),
    categoryVerified: boolean('category_verified').notNull().default(false),
    bio: text('bio'),
    contact: text('contact').notNull(),
    links: jsonb('links').$type<ProfileLink[]>().notNull().default([]),
    travelBufferMinutes: integer('travel_buffer_minutes').notNull().default(30),
    defaultSetMinutes: integer('default_set_minutes'),
    /** Год первого выступления — из него и частоты считается примерный опыт. */
    startedYear: integer('started_year'),
    /** Сколько в среднем выступает в месяц. */
    gigsPerMonth: integer('gigs_per_month'),
    /** Длины сетов в минутах, которые есть у комика (3, 5, 10…). */
    setLengths: jsonb('set_lengths').$type<number[]>().notNull().default([]),
    /** Языки выступлений: ru, en, kk. */
    languages: jsonb('languages').$type<string[]>().notNull().default([]),
    isSearchable: boolean('is_searchable').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('comedian_profiles_city_idx').on(t.cityId)],
);

export const comedianPhotos = pgTable(
  'comedian_photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    s3Key: text('s3_key').notNull(),
    previewS3Key: text('preview_s3_key').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index('comedian_photos_user_idx').on(t.userId)],
);

export const organizerProfiles = pgTable('organizer_profiles', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  displayName: text('display_name').notNull(),
  projectName: text('project_name'),
  cityId: integer('city_id')
    .notNull()
    .references(() => cities.id),
  contact: text('contact'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// Новая площадка ждёт проверки админом; до неё её видит и может выбрать только автор.
export const venueStatusEnum = pgEnum('venue_status', ['pending', 'approved', 'rejected']);

// Тип площадки — плашка на фото в карточке.
export const venueKindEnum = pgEnum('venue_kind', ['club', 'bar', 'hall', 'other']);

export const venues = pgTable(
  'venues',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    address: text('address').notNull(),
    cityId: integer('city_id')
      .notNull()
      .references(() => cities.id),
    timezone: text('timezone').notNull(),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    // Лого (квадрат); фото площадки — в venue_photos.
    logoS3Key: text('logo_s3_key'),
    // Мест на площадке; null — не указано. При нескольких залах — их сумма.
    capacity: integer('capacity'),
    // Залы, если их несколько (название и места); null — один зал.
    halls: jsonb('halls').$type<Array<{ name: string; capacity: number }>>(),
    // Порядок в списке города: меньше — выше; null — после них, по алфавиту.
    priority: integer('priority'),
    // Тип площадки; null — у площадок, добавленных до появления поля.
    kind: venueKindEnum('kind'),
    // Сайт площадки (необязательно), полный URL.
    website: text('website'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    // Владелец, назначенный админом. Пока он есть, новые события на площадке ставят только
    // он и одобренные им представители; карточку площадки правит он, а не автор.
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    // Площадка, у которой уже был владелец: без него события на ней не ставит никто,
    // пока админ не назначит нового (а не «снова открыта всем»).
    ownerOnly: boolean('owner_only').notNull().default(false),
    status: venueStatusEnum('status').notNull().default('pending'),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    // Причина отказа — у отклонённой площадки, которую нельзя удалить (на ней есть события).
    rejectReason: text('reject_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    index('venues_city_idx').on(t.cityId),
    index('venues_status_idx').on(t.status),
    index('venues_owner_idx').on(t.ownerId),
  ],
);

/** pending — организатор попросил доступ; approved — владелец разрешил ставить события. */
export const venueRepresentativeStatusEnum = pgEnum('venue_representative_status', [
  'pending',
  'approved',
]);

// Представители площадки: организаторы, которые ставят события на площадке с владельцем.
// Отказ и снятие удаляют строку — попросить можно снова.
export const venueRepresentatives = pgTable(
  'venue_representatives',
  {
    venueId: uuid('venue_id')
      .notNull()
      .references(() => venues.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: venueRepresentativeStatusEnum('status').notNull(),
    createdAt: createdAt(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.venueId, t.userId] }),
    index('venue_representatives_user_idx').on(t.userId),
  ],
);

// Фото площадки (галерея, листается в карточке); превью — для карточки.
export const venuePhotos = pgTable(
  'venue_photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    venueId: uuid('venue_id')
      .notNull()
      .references(() => venues.id, { onDelete: 'cascade' }),
    s3Key: text('s3_key').notNull(),
    previewS3Key: text('preview_s3_key').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index('venue_photos_venue_idx').on(t.venueId)],
);

// tryout — «Проверка», paid — «Платка», concert показывается как «Шоу».
export const eventFormatEnum = pgEnum('event_format', [
  'open_mic',
  'showcase',
  'concert',
  'other',
  'tryout',
  'paid',
]);
export const eventStatusEnum = pgEnum('event_status', [
  'draft',
  'recruiting',
  'lineup_locked',
  'finished',
  'cancelled',
]);
export const participationSourceEnum = pgEnum('participation_source', [
  'application',
  'link',
  'invitation',
]);
export const participationStatusEnum = pgEnum('participation_status', [
  'pending',
  'invited',
  'counter_proposed',
  'accepted',
  'reserve',
  'rejected',
  'declined',
  'withdrawn',
  'removed',
]);
export const dayConfirmationEnum = pgEnum('day_confirmation', ['none', 'confirmed', 'declined']);
export const attendanceEnum = pgEnum('attendance', ['unknown', 'present', 'absent']);
export const staffRoleEnum = pgEnum('staff_role', ['host']);
/** Ведущего зовут, а не назначают: он принимает или отказывается. */
export const staffStatusEnum = pgEnum('staff_status', ['invited', 'accepted', 'declined']);
export const busyKindEnum = pgEnum('busy_kind', ['busy', 'manual_gig']);
export const notificationKindEnum = pgEnum('notification_kind', [
  'invitation_received',
  'invitation_auto_accepted',
  'application_accepted',
  'application_rejected',
  'moved_to_reserve',
  'promoted_from_reserve',
  'removed_from_lineup',
  'event_changed',
  'event_cancelled',
  'lineup_position_changed',
  'day_digest',
  'day_digest_repeat',
  'unconfirmed_alert',
  'withdrawal_alert',
  'pre_show_reminder',
  'replacement_request',
  'counter_proposal_received',
  'new_application',
  'broadcast',
  'host_invitation',
  'venue_submitted',
  'venue_approved',
  'venue_rejected',
  'admin_granted',
  'event_chat_invite',
  'invitation_accepted',
  'invitation_declined',
  'host_answered',
  // Владельцы площадок и их представители.
  'venue_owner_granted',
  'venue_access_requested',
  'venue_access_granted',
  'venue_access_declined',
  'venue_access_revoked',
]);
export const notificationStatusEnum = pgEnum('notification_status', [
  'pending',
  // Планировщик забрал и поставил в очередь отправки.
  'queued',
  'sent',
  'cancelled',
  'failed',
]);

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizerId: uuid('organizer_id')
      .notNull()
      .references(() => users.id),
    venueId: uuid('venue_id')
      .notNull()
      .references(() => venues.id),
    title: text('title').notNull(),
    format: eventFormatEnum('format').notNull(),
    formatNote: text('format_note'),
    /** Языки выступлений: ru, kk, en (как у комиков). */
    languages: jsonb('languages').$type<string[]>().notNull().default(['ru']),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }),
    // Конец окна события: ends_at или расчёт по слотам (eventWindow из domain).
    // Хранится, чтобы искать пересечения через tstzrange && с GiST-индексом.
    windowEndsAt: timestamp('window_ends_at', { withTimezone: true }).notNull(),
    slotsCount: integer('slots_count').notNull(),
    setMinutes: integer('set_minutes').notNull(),
    gapMinutes: integer('gap_minutes').notNull().default(2),
    conditions: text('conditions').notNull().default(''),
    recruitmentOpen: boolean('recruitment_open').notNull().default(false),
    recruitmentLinkToken: text('recruitment_link_token').unique(),
    // SPEC §14, вопрос 2: видят ли комики состав. По умолчанию — да.
    showLineup: boolean('show_lineup').notNull().default(true),
    status: eventStatusEnum('status').notNull().default('draft'),
    lineupVersion: integer('lineup_version').notNull().default(0),
    // Чат события в Telegram: группа, которую организатор выбрал или создал через бота.
    // Вступают по ссылке с заявкой — бот одобряет только участников события.
    chatId: uuid('chat_id').references((): AnyPgColumn => telegramChats.id, {
      onDelete: 'set null',
    }),
    chatInviteLink: text('chat_invite_link'),
    /** request_id кнопки «Выбрать группу», которую бот прислал организатору (int32). */
    chatRequestId: integer('chat_request_id'),
    /** Название группы ведёт бот: «дата, время · площадка · событие», обновляется при правках. */
    chatTitleAuto: boolean('chat_title_auto').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('events_organizer_idx').on(t.organizerId, t.startsAt),
    index('events_open_idx').on(t.status, t.recruitmentOpen, t.startsAt),
    index('events_window_gist').using('gist', sql`tstzrange(${t.startsAt}, ${t.windowEndsAt})`),
  ],
);

export const participations = pgTable(
  'participations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    comedianId: uuid('comedian_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    source: participationSourceEnum('source').notNull(),
    status: participationStatusEnum('status').notNull(),
    position: integer('position'),
    setMinutesOverride: integer('set_minutes_override'),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    autoAccepted: boolean('auto_accepted').notNull().default(false),
    // Приглашение на замену выбывшего (этап 5): первый принявший занимает позицию.
    isUrgent: boolean('is_urgent').notNull().default(false),
    // Кого заменяет срочно позванный резервист (его позицию он займёт).
    replacementFor: uuid('replacement_for'),
    // Сопроводительный текст заявки или приглашения.
    message: text('message'),
    counterProposal: text('counter_proposal'),
    dayConfirmation: dayConfirmationEnum('day_confirmation').notNull().default('none'),
    dayConfirmedAt: timestamp('day_confirmed_at', { withTimezone: true }),
    attendance: attendanceEnum('attendance').notNull().default('unknown'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('participations_event_comedian_uq').on(t.eventId, t.comedianId),
    index('participations_comedian_idx').on(t.comedianId, t.status),
    index('participations_event_idx').on(t.eventId, t.status),
  ],
);

export const participationEvents = pgTable(
  'participation_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    participationId: uuid('participation_id')
      .notNull()
      .references(() => participations.id, { onDelete: 'cascade' }),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    fromStatus: participationStatusEnum('from_status'),
    toStatus: participationStatusEnum('to_status').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index('participation_events_participation_idx').on(t.participationId)],
);

export const eventStaff = pgTable(
  'event_staff',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: staffRoleEnum('role').notNull().default('host'),
    status: staffStatusEnum('status').notNull().default('invited'),
    permissions: jsonb('permissions').$type<Record<string, boolean>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] })],
);

export const busySlots = pgTable(
  'busy_slots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    title: text('title'),
    kind: busyKindEnum('kind').notNull(),
    venueText: text('venue_text'),
    createdAt: createdAt(),
  },
  (t) => [
    index('busy_slots_user_idx').on(t.userId),
    index('busy_slots_window_gist').using('gist', sql`tstzrange(${t.startsAt}, ${t.endsAt})`),
  ],
);

/** Поездка комика: в эти дни он в другом городе и его видят организаторы этого города. */
export const comedianTrips = pgTable(
  'comedian_trips',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    comedianId: uuid('comedian_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cityId: integer('city_id')
      .notNull()
      .references(() => cities.id),
    startsOn: date('starts_on').notNull(),
    endsOn: date('ends_on').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('comedian_trips_comedian_idx').on(t.comedianId, t.endsOn),
    index('comedian_trips_city_idx').on(t.cityId, t.endsOn),
  ],
);
export type ComedianTrip = typeof comedianTrips.$inferSelect;

export const autoAcceptRules = pgTable(
  'auto_accept_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    comedianId: uuid('comedian_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    organizerId: uuid('organizer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // null — любые форматы / дни; дни недели ISO 1..7.
    formats: eventFormatEnum('formats').array(),
    weekdays: integer('weekdays').array(),
    // «HH:mm» по местному времени площадки.
    timeFrom: text('time_from'),
    timeTo: text('time_to'),
    maxGigsPerDay: integer('max_gigs_per_day'),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: createdAt(),
  },
  // Одно правило на пару комик — организатор.
  (t) => [uniqueIndex('auto_accept_rules_pair_uq').on(t.comedianId, t.organizerId)],
);

export const calendarFeeds = pgTable('calendar_feeds', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  token: text('token').notNull().unique(),
  createdAt: createdAt(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  /** Когда календарь (Apple и др.) последний раз забирал ленту: значит, подписка работает. */
  lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true }),
});

export const telegramChats = pgTable('telegram_chats', {
  id: uuid('id').primaryKey().defaultRandom(),
  telegramChatId: bigint('telegram_chat_id', { mode: 'number' }).notNull().unique(),
  title: text('title').notNull(),
  // group | supergroup | channel
  type: text('type').notNull(),
  addedBy: uuid('added_by').references(() => users.id, { onDelete: 'set null' }),
  botCanPost: boolean('bot_can_post').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const eventPosts = pgTable(
  'event_posts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => telegramChats.id, { onDelete: 'cascade' }),
    telegramMessageId: bigint('telegram_message_id', { mode: 'number' }).notNull(),
    createdAt: createdAt(),
  },
  // Один анонс события в чат: повторная публикация обновляет его.
  (t) => [uniqueIndex('event_posts_event_chat_uq').on(t.eventId, t.chatId)],
);

export const scheduledNotifications = pgTable(
  'scheduled_notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: notificationKindEnum('kind').notNull(),
    participationId: uuid('participation_id').references(() => participations.id, {
      onDelete: 'cascade',
    }),
    eventId: uuid('event_id').references(() => events.id, { onDelete: 'cascade' }),
    sendAt: timestamp('send_at', { withTimezone: true }).notNull(),
    status: notificationStatusEnum('status').notNull().default('pending'),
    dedupeKey: text('dedupe_key').notNull().unique(),
    // Параметры сообщения (текст рассылки и т.п.); у дайджеста после отправки — какие участия он покрыл.
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('scheduled_notifications_due_idx').on(t.status, t.sendAt),
    index('scheduled_notifications_participation_idx').on(t.participationId),
    index('scheduled_notifications_event_idx').on(t.eventId),
  ],
);

// --- Google Календарь ---

export const googleLinkStatusEnum = pgEnum('google_link_status', ['active', 'revoked']);

/**
 * Подключённый Google-аккаунт комика. Refresh-токен хранится зашифрованным (AES-GCM,
 * ключ GOOGLE_TOKEN_KEY). target_calendar_id — куда пишем выступления;
 * own_calendar_id — отдельный календарь, который мы создали сами (чтобы не плодить второй).
 */
export const googleCalendarLinks = pgTable('google_calendar_links', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  googleEmail: text('google_email').notNull(),
  refreshTokenEnc: text('refresh_token_enc').notNull(),
  scopes: text('scopes').notNull(),
  status: googleLinkStatusEnum('status').notNull().default('active'),
  targetCalendarId: text('target_calendar_id'),
  targetCalendarName: text('target_calendar_name'),
  ownCalendarId: text('own_calendar_id'),
  /** Учитывать занятость из Google при проверке пересечений и автопринятии. */
  readBusy: boolean('read_busy').notNull().default(true),
  /** null — нужна полная синхронизация при ближайшем проходе worker. */
  syncedAt: timestamp('synced_at', { withTimezone: true }),
  busySyncedAt: timestamp('busy_synced_at', { withTimezone: true }),
  lastError: text('last_error'),
  /** Аренда синхронизации: API и worker не пишут в Google одного человека одновременно. */
  syncLockUntil: timestamp('sync_lock_until', { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Какие наши записи уже лежат в Google и в каком виде (hash — чтобы не переписывать без нужды). */
export const googleCalendarEvents = pgTable(
  'google_calendar_events',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** participation:<id> | busy:<id> */
    itemKey: text('item_key').notNull(),
    calendarId: text('calendar_id').notNull(),
    googleEventId: text('google_event_id').notNull(),
    contentHash: text('content_hash').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.itemKey] })],
);

/** Занятость, прочитанная из Google: только время, без названий и описаний. */
export const externalBusy = pgTable(
  'external_busy',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    source: text('source').notNull().default('google'),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('external_busy_user_idx').on(t.userId),
    index('external_busy_window_gist').using('gist', sql`tstzrange(${t.startsAt}, ${t.endsAt})`),
  ],
);

export type GoogleCalendarLink = typeof googleCalendarLinks.$inferSelect;
export type GoogleCalendarEventRow = typeof googleCalendarEvents.$inferSelect;
export type ExternalBusy = typeof externalBusy.$inferSelect;

export type User = typeof users.$inferSelect;
export type City = typeof cities.$inferSelect;
export type ComedianProfile = typeof comedianProfiles.$inferSelect;
export type ComedianPhoto = typeof comedianPhotos.$inferSelect;
export type OrganizerProfile = typeof organizerProfiles.$inferSelect;
export type Venue = typeof venues.$inferSelect;
export type Event = typeof events.$inferSelect;
export type Participation = typeof participations.$inferSelect;
export type EventStaff = typeof eventStaff.$inferSelect;
export type BusySlot = typeof busySlots.$inferSelect;
export type ScheduledNotification = typeof scheduledNotifications.$inferSelect;
export type AutoAcceptRuleRow = typeof autoAcceptRules.$inferSelect;
export type TelegramChat = typeof telegramChats.$inferSelect;

export type VenuePhoto = typeof venuePhotos.$inferSelect;
