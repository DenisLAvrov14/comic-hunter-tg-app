import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ru,
  type EventDetails,
  type InvitationsResponse,
  type Lineup,
  type LineupItem,
  type ParticipationAction,
  type StaffMember,
} from '@standup/shared';
import { Icon } from '../icons';
import { api, ApiRequestError } from '../api';
import {
  ActionError,
  ConflictList,
  ConflictPrompt,
  EventCard,
  HostAnswer,
  useParticipationAction,
} from '../events-ui';
import { formatTime } from '../format';
import { haptic, openTelegramUrl, setVerticalSwipes, withConfirm } from '../telegram';
import {
  Avatar,
  BackButton,
  CardTitle,
  Empty,
  ErrorText,
  MissingText,
  Screen,
  TextField,
  useRequired,
} from '../ui';

const t = ru.app;
const l = t.lineup;

type Tab = 'accepted' | 'applications' | 'invitations' | 'reserve';

interface Rights {
  organizer: boolean;
  reorder: boolean;
  attendance: boolean;
  callReserve: boolean;
  notify: boolean;
}

function rightsOf(e: EventDetails): Rights {
  const p = e.viewer.staffPermissions ?? {};
  const o = e.viewer.isOrganizer;
  return {
    organizer: o,
    reorder: o || !!p.can_reorder,
    attendance: o || !!p.can_mark_attendance,
    callReserve: o || !!p.can_call_reserve,
    notify: o || !!p.can_notify_lineup,
  };
}

/** Экран состава: организатор — всё, ведущий — в пределах своих прав (SPEC §5, §6.3). */
export function LineupScreen() {
  const { id } = useParams();
  const eventQ = useQuery({ queryKey: ['event', id], queryFn: () => api.event(id!) });
  // Второй редактор видит изменения: опрос каждые 5 секунд.
  const lineupQ = useQuery({
    queryKey: ['lineup', id],
    queryFn: () => api.lineup(id!),
    refetchInterval: 5000,
  });

  useEffect(() => {
    setVerticalSwipes(false);
    return () => setVerticalSwipes(true);
  }, []);

  if (eventQ.isPending) return <p className="center hint">{t.loading}</p>;
  const event = eventQ.data;
  // Управляет только организатор; ведущий смотрит событие на обычной карточке.
  if (!event?.viewer.isOrganizer) {
    return <p className="center hint">{t.events.notFound}</p>;
  }
  return (
    <Screen title={event.title} back={<BackButton to="/my-events" />}>
      <SavedBanner />
      <InvitedBanner />
      <LineupBody event={event} lineup={lineupQ.data} rights={rightsOf(event)} />
    </Screen>
  );
}

/** Что показать после формы события. */
export type SavedNotice = 'published' | 'draft' | 'saved';

/** «Событие опубликовано» и т.п. — сразу после формы события, пока не ушли с экрана. */
function SavedBanner() {
  const saved = (useLocation().state as { saved?: SavedNotice } | null)?.saved;
  if (!saved) return null;
  return (
    <div className="notice-success" role="status">
      <strong>{t.eventForm.savedNotice[saved]}</strong>
      <span>{t.eventForm.savedHint[saved]}</span>
    </div>
  );
}

/** Итог «Пригласить комиков»: сколько ушло и что будет дальше. */
function InvitedBanner() {
  const invited = (useLocation().state as { invited?: InvitationsResponse } | null)?.invited;
  if (!invited) return null;
  const v = t.invite;
  return (
    <div className="notice-success" role="status">
      <strong>{v.sentTitle(invited.invited.length)}</strong>
      <span>{v.sentHint}</span>
      {invited.autoAccepted.length > 0 && <span>{v.sentAuto(invited.autoAccepted.length)}</span>}
      {invited.skipped.length > 0 && <span>{v.sentSkipped(invited.skipped.length)}</span>}
    </div>
  );
}

const TABS: readonly Tab[] = ['accepted', 'applications', 'invitations', 'reserve'];

function LineupBody({
  event,
  lineup,
  rights,
}: {
  event: EventDetails;
  lineup: Lineup | undefined;
  rights: Rights;
}) {
  const [params] = useSearchParams();
  const [tab, setTab] = useState<Tab>(() => {
    const asked = params.get('tab') as Tab | null;
    return asked && TABS.includes(asked) && rights.organizer ? asked : 'accepted';
  });
  const [replacing, setReplacing] = useState<LineupItem | null>(null);
  const action = useParticipationAction([
    ['lineup', event.id],
    ['event', event.id],
  ]);
  const active = event.status !== 'cancelled' && event.status !== 'finished';
  const tabs: Tab[] = rights.organizer
    ? ['accepted', 'applications', 'invitations', 'reserve']
    : ['accepted', 'reserve'];

  return (
    <>
      <EventCard e={event} to={`/events/${event.id}`} />
      {rights.organizer && active && (
        <div className="stack">
          <Link className="button-link" to={`/events/${event.id}/invite`}>
            {t.manage.invite}
          </Link>
          <Link className="button-link secondary" to={`/events/${event.id}/edit`}>
            {t.manage.edit}
          </Link>
        </div>
      )}

      <div className="tabs">
        {tabs.map((k) => (
          <button key={k} className={tab === k ? 'tab active' : 'tab'} onClick={() => setTab(k)}>
            <span className="tab-label">{t.manage.tabs[k]}</span>
            {(lineup?.[k].length ?? 0) > 0 && <span className="count">{lineup![k].length}</span>}
          </button>
        ))}
      </div>
      <ActionError action={action} />

      {!lineup ? (
        <p className="hint">{t.loading}</p>
      ) : replacing ? (
        <Replacement
          event={event}
          lineup={lineup}
          dropped={replacing}
          onDone={() => setReplacing(null)}
        />
      ) : tab === 'accepted' ? (
        <AcceptedList
          event={event}
          lineup={lineup}
          rights={rights}
          action={action}
          active={active}
          onReplace={setReplacing}
        />
      ) : tab === 'applications' ? (
        <Applications event={event} items={lineup.applications} action={action} active={active} />
      ) : (
        <>
          {tab === 'invitations' && <InvitationsSummary lineup={lineup} />}
          {tab === 'invitations' && lineup.invitations.length > 0 && (
            <h2 className="section-title">{l.waitingTitle}</h2>
          )}
          {/* Во «Позвали» пустой список ожидающих не нужен — хватает сводки. */}
          {(tab !== 'invitations' || lineup.invitations.length > 0) && (
            <SimpleList
              event={event}
              items={lineup[tab]}
              action={action}
              disabled={!active || !rights.organizer}
            />
          )}
          {tab === 'invitations' && (
            <ClosedList
              event={event}
              items={lineup.closed.filter((i) => i.source === 'invitation')}
            />
          )}
        </>
      )}

      {rights.organizer && lineup && <Hosts event={event} staff={lineup.staff} />}

      <Tools event={event} rights={rights} active={active} />
    </>
  );
}

// --- Состав с перетаскиванием ---

function AcceptedList({
  event,
  lineup,
  rights,
  action,
  active,
  onReplace,
}: {
  event: EventDetails;
  lineup: Lineup;
  rights: Rights;
  action: ReturnType<typeof useParticipationAction>;
  active: boolean;
  onReplace: (item: LineupItem) => void;
}) {
  const queryClient = useQueryClient();
  const [order, setOrder] = useState<LineupItem[]>(lineup.accepted);
  const [notice, setNotice] = useState<string | null>(null);
  // Пока ничего не тащим, показываем данные с сервера (в том числе после опроса).
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    if (!dragging) setOrder(lineup.accepted);
  }, [lineup.accepted, dragging]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.reorder(event.id, ids, lineup.version),
    onSuccess: (fresh) => {
      haptic('success');
      setNotice(null);
      queryClient.setQueryData(['lineup', event.id], fresh);
    },
    onError: (e) => {
      haptic('error');
      if (e instanceof ApiRequestError && e.code === 'VERSION_MISMATCH')
        setNotice(l.versionConflict);
      void queryClient.invalidateQueries({ queryKey: ['lineup', event.id] });
    },
    onSettled: () => setDragging(false),
  });

  function onDragEnd(e: DragEndEvent) {
    const from = order.findIndex((x) => x.id === e.active.id);
    const to = order.findIndex((x) => x.id === e.over?.id);
    if (from < 0 || to < 0 || from === to) {
      setDragging(false);
      return;
    }
    const next = arrayMove(order, from, to);
    setOrder(next);
    reorder.mutate(next.map((x) => x.id));
  }

  if (order.length === 0) return <Empty text={t.manage.empty} icon="people" />;
  const canDrag = rights.reorder && active;
  // Отмечать «пришёл / не пришёл» имеет смысл, когда событие уже началось.
  const started = Date.now() >= new Date(event.startsAt).getTime();
  return (
    <>
      {notice && <p className="warning">{notice}</p>}
      <ErrorText
        error={
          reorder.error instanceof ApiRequestError && reorder.error.code === 'VERSION_MISMATCH'
            ? null
            : reorder.error
        }
      />
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={() => setDragging(true)}
        onDragCancel={() => setDragging(false)}
        onDragEnd={onDragEnd}
      >
        <SortableContext items={order.map((x) => x.id)} strategy={verticalListSortingStrategy}>
          <div className="list">
            {order.map((item, i) => (
              <SortableRow key={item.id} id={item.id} disabled={!canDrag}>
                <ItemHead item={{ ...item, position: i + 1 }} timezone={event.timezone} />
                <DayStatus item={item} />
                {rights.attendance && active && started && (
                  <div className="action-bar">
                    <Attendance item={item} eventId={event.id} />
                  </div>
                )}
                <div className="action-bar">
                  {rights.callReserve && active && lineup.reserve.length > 0 && (
                    <button className="secondary" onClick={() => onReplace(item)}>
                      {l.replace}
                    </button>
                  )}
                  {rights.organizer &&
                    active &&
                    (
                      [
                        ['reserve', t.manage.toReserve],
                        ['remove', t.manage.remove],
                      ] as const
                    ).map(([a, label]) => (
                      <button
                        key={a}
                        className={`row-action ${a === 'remove' ? 'danger' : 'secondary'}`}
                        disabled={action.busy !== null}
                        aria-label={label}
                        title={label}
                        onClick={() => action.run(item.id, a)}
                      >
                        <Icon name={a === 'remove' ? 'close' : 'down'} />
                      </button>
                    ))}
                </div>
              </SortableRow>
            ))}
          </div>
        </SortableContext>
      </DndContext>
    </>
  );
}

function SortableRow({
  id,
  disabled,
  children,
}: {
  id: string;
  disabled: boolean;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled,
  });
  return (
    <div
      ref={setNodeRef}
      className={`lineup-row${isDragging ? ' dragging' : ''}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      <div className="row">
        {!disabled && (
          <span className="handle" aria-label={l.dragHint} {...attributes} {...listeners}>
            ⋮⋮
          </span>
        )}
        <div className="grow stack">{children}</div>
      </div>
    </div>
  );
}

function ItemHead({ item, timezone }: { item: LineupItem; timezone: string }) {
  const c = item.comedian;
  return (
    <div className="row">
      {item.position !== null && <span className="position">{item.position}</span>}
      <Avatar url={c.photoUrl} name={c.stageName} />
      <div className="grow stack-tight">
        <strong>{c.stageName}</strong>
        <span className="hint">
          {c.contact}
          {item.stageStart ? ` · ${t.manage.stageAt(formatTime(item.stageStart, timezone))}` : ''}
          {item.autoAccepted ? ` · ${t.events.autoAccepted}` : ''}
          {item.isUrgent ? ` · ${l.calling}` : ''}
        </span>
      </div>
    </div>
  );
}

function DayStatus({ item }: { item: LineupItem }) {
  if (item.dayConfirmation === 'none') return null;
  return (
    <span className={item.dayConfirmation === 'confirmed' ? 'success' : 'danger-text'}>
      {item.dayConfirmation === 'confirmed' ? `✓ ${l.confirmed}` : `✕ ${l.declinedDay}`}
    </span>
  );
}

function Attendance({ item, eventId }: { item: LineupItem; eventId: string }) {
  const queryClient = useQueryClient();
  const mark = useMutation({
    mutationFn: (value: 'unknown' | 'present' | 'absent') => api.attendance(item.id, value),
    onSuccess: () => {
      haptic();
      void queryClient.invalidateQueries({ queryKey: ['lineup', eventId] });
    },
  });
  return (
    <>
      {(['present', 'absent'] as const).map((v) => (
        <button
          key={v}
          className={item.attendance === v ? '' : 'secondary'}
          disabled={mark.isPending}
          onClick={() => mark.mutate(item.attendance === v ? 'unknown' : v)}
        >
          {l[v]}
        </button>
      ))}
    </>
  );
}

// --- Заявки с массовыми действиями ---

function Applications({
  event,
  items,
  action,
  active,
}: {
  event: EventDetails;
  items: LineupItem[];
  action: ReturnType<typeof useParticipationAction>;
  active: boolean;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    setSelected((s) => s.filter((id) => items.some((i) => i.id === id)));
  }, [items]);

  // Выбранные обрабатываются по очереди; на пересечении — остановка с предупреждением у записи.
  async function bulk(a: ParticipationAction) {
    setRunning(true);
    for (const id of selected) {
      if (!(await action.run(id, a))) break;
    }
    setRunning(false);
  }

  if (items.length === 0) return <Empty text={t.manage.empty} icon="people" />;
  const disabled = !active || running || action.busy !== null;
  return (
    <>
      {selected.length > 0 && (
        <div className="bulk">
          <span className="hint">{l.selected(selected.length)}</span>
          <div className="action-bar">
            <button disabled={disabled} onClick={() => bulk('accept')}>
              {l.acceptSelected}
            </button>
            <button className="secondary" disabled={disabled} onClick={() => bulk('reserve')}>
              {l.reserveSelected}
            </button>
            <button className="secondary" disabled={disabled} onClick={() => bulk('reject')}>
              {l.rejectSelected}
            </button>
          </div>
        </div>
      )}
      <div className="list">
        {items.map((item) => (
          <div key={item.id} className="lineup-row">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={selected.includes(item.id)}
                onChange={(e) =>
                  setSelected((s) =>
                    e.target.checked ? [...s, item.id] : s.filter((x) => x !== item.id),
                  )
                }
              />
              <ItemHead item={item} timezone={event.timezone} />
            </label>
            <ItemDetails item={item} timezone={event.timezone} />
            <RowActions item={item} action={action} disabled={disabled} />
            <ConflictPrompt action={action} forId={item.id} timezone={event.timezone} />
          </div>
        ))}
      </div>
    </>
  );
}

const rowActions: Record<string, Array<[ParticipationAction, string]>> = {
  pending: [
    ['accept', t.manage.accept],
    ['reserve', t.manage.toReserve],
    ['reject', t.manage.reject],
  ],
  counter_proposed: [
    ['accept', t.manage.accept],
    ['reject', t.manage.reject],
  ],
  invited: [['remove', t.manage.remove]],
  reserve: [
    ['promote', t.manage.promote],
    ['remove', t.manage.remove],
  ],
};

function RowActions({
  item,
  action,
  disabled,
}: {
  item: LineupItem;
  action: ReturnType<typeof useParticipationAction>;
  disabled: boolean;
}) {
  const actions = rowActions[item.status] ?? [];
  if (actions.length === 0) return null;
  return (
    <div className="action-bar">
      {actions.map(([a, label]) => (
        <button
          key={a}
          className={
            a === 'accept' || a === 'promote'
              ? ''
              : a === 'reject' || a === 'remove'
                ? 'danger'
                : 'secondary'
          }
          disabled={disabled}
          onClick={() => action.run(item.id, a)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function ItemDetails({ item, timezone }: { item: LineupItem; timezone: string }) {
  return (
    <>
      {item.status === 'counter_proposed' && (
        <span className="hint">{t.participationStatuses.counter_proposed}</span>
      )}
      {item.message && (
        <p className="quote">
          {t.manage.message}: {item.message}
        </p>
      )}
      {item.counterProposal && item.status === 'counter_proposed' && (
        <p className="quote">
          {t.manage.counterProposal}: {item.counterProposal}
        </p>
      )}
      <ConflictList conflicts={item.conflicts} timezone={timezone} />
    </>
  );
}

function SimpleList({
  event,
  items,
  action,
  disabled,
}: {
  event: EventDetails;
  items: LineupItem[];
  action: ReturnType<typeof useParticipationAction>;
  disabled: boolean;
}) {
  if (items.length === 0) return <Empty text={t.manage.empty} icon="people" />;
  return (
    <div className="list">
      {items.map((item) => (
        <div key={item.id} className="lineup-row">
          <ItemHead item={item} timezone={event.timezone} />
          <ItemDetails item={item} timezone={event.timezone} />
          {!disabled && <RowActions item={item} action={action} disabled={action.busy !== null} />}
          <ConflictPrompt action={action} forId={item.id} timezone={event.timezone} />
        </div>
      ))}
    </div>
  );
}

const refused = (i: LineupItem) => i.status === 'declined' || i.status === 'withdrawn';

/** Сводка по приглашениям: сколько позвали и что ответили. */
function InvitationsSummary({ lineup }: { lineup: Lineup }) {
  const fromInvite = (xs: LineupItem[]) => xs.filter((i) => i.source === 'invitation');
  const closed = fromInvite(lineup.closed);
  const waiting = lineup.invitations.length;
  const accepted = fromInvite(lineup.accepted).length + fromInvite(lineup.reserve).length;
  const declined = closed.filter(refused).length;
  const total = waiting + accepted + closed.length;
  if (total === 0) return <p className="hint">{l.noInvitations}</p>;
  return (
    <div className="invite-summary">
      <span>
        <strong>{total}</strong> {l.summary.total}
      </span>
      <span>
        <strong>{waiting}</strong> {l.summary.waiting}
      </span>
      <span>
        <strong>{accepted}</strong> {l.summary.accepted}
      </span>
      <span className={declined ? 'danger-text' : undefined}>
        <strong>{declined}</strong> {l.summary.declined}
      </span>
    </div>
  );
}

/**
 * Приглашения, на которые уже не ждём ответа. Отказавшиеся — отдельным списком, чтобы
 * сразу было видно, кого заменить; ниже — отозванные и не ответившие до начала.
 */
function ClosedList({ event, items }: { event: EventDetails; items: LineupItem[] }) {
  const declined = items.filter(refused);
  const other = items.filter((i) => !refused(i));
  return (
    <>
      <ClosedGroup event={event} title={l.declinedTitle} items={declined} />
      <ClosedGroup event={event} title={l.closedInvitations} items={other} />
    </>
  );
}

function ClosedGroup({
  event,
  title,
  items,
}: {
  event: EventDetails;
  title: string;
  items: LineupItem[];
}) {
  if (items.length === 0) return null;
  return (
    <>
      <h2 className="section-title">{title}</h2>
      <div className="list">
        {items.map((item) => (
          <div key={item.id} className="lineup-row muted">
            <ItemHead item={item} timezone={event.timezone} />
            <span className={refused(item) ? 'danger-text' : 'hint'}>
              {refused(item)
                ? l.declinedInvite
                : item.status === 'invited'
                  ? l.noAnswer
                  : t.participationStatuses[item.status]}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

// --- Замена из резерва ---

function Replacement({
  event,
  lineup,
  dropped,
  onDone,
}: {
  event: EventDetails;
  lineup: Lineup;
  dropped: LineupItem;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  // Без пересечений — наверху.
  const reserves = useMemo(
    () => [...lineup.reserve].sort((a, b) => a.conflicts.length - b.conflicts.length),
    [lineup.reserve],
  );
  const [selected, setSelected] = useState<string[]>(() =>
    reserves.filter((r) => r.conflicts.length === 0).map((r) => r.id),
  );
  const call = useMutation({
    mutationFn: () => api.replacement(event.id, dropped.id, selected),
    onSuccess: (fresh) => {
      haptic('success');
      queryClient.setQueryData(['lineup', event.id], fresh);
      onDone();
    },
    onError: () => haptic('error'),
  });

  return (
    <section className="card">
      <h2>{l.replaceTitle(dropped.comedian.stageName)}</h2>
      <p className="hint">{l.replaceHint}</p>
      {reserves.length === 0 ? (
        <p className="hint">{l.noReserve}</p>
      ) : (
        <div className="list">
          {reserves.map((r) => (
            <label key={r.id} className={`pick${selected.includes(r.id) ? ' selected' : ''}`}>
              <input
                type="checkbox"
                checked={selected.includes(r.id)}
                onChange={() =>
                  setSelected((s) =>
                    s.includes(r.id) ? s.filter((x) => x !== r.id) : [...s, r.id],
                  )
                }
              />
              <span className="grow stack">
                <ItemHead item={r} timezone={event.timezone} />
                <ConflictList conflicts={r.conflicts} timezone={event.timezone} />
              </span>
            </label>
          ))}
        </div>
      )}
      <ErrorText error={call.error} />
      <div className="action-bar">
        <button disabled={selected.length === 0 || call.isPending} onClick={() => call.mutate()}>
          {l.call(selected.length)}
        </button>
        <button className="secondary" onClick={onDone}>
          {t.back}
        </button>
      </div>
    </section>
  );
}

// --- Афиша, рассылка, чаты, ссылка ---

function Tools({
  event,
  rights,
  active,
}: {
  event: EventDetails;
  rights: Rights;
  active: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [copied, setCopied] = useState<'poster' | 'link' | null>(null);
  const [text, setText] = useState('');
  const config = useQuery({
    queryKey: ['authConfig'],
    queryFn: api.authConfig,
    staleTime: Infinity,
  });

  const copy = async (what: 'poster' | 'link', value: string) => {
    await navigator.clipboard?.writeText(value);
    setCopied(what);
    haptic('success');
  };
  const poster = useMutation({
    mutationFn: () => api.posterText(event.id),
    onSuccess: (r) => copy('poster', r.text),
  });
  const broadcastRequired = useRequired([[l.broadcastText, text.trim() !== '']]);
  const broadcast = useMutation({
    mutationFn: () => api.broadcast(event.id, text.trim()),
    onSuccess: () => {
      setText('');
      haptic('success');
    },
  });
  const eventMutation = useMutation({
    mutationFn: (fn: () => Promise<EventDetails>) => fn(),
    onSuccess: (e) => {
      haptic('success');
      void queryClient.invalidateQueries({ queryKey: ['events'] });
      // Удалённое (отменённое) событие из списков пропадает — возвращаемся к ним.
      if (e.status === 'cancelled') navigate('/my-events', { replace: true });
      else if (e.id !== event.id) navigate(`/events/${e.id}/manage`);
      else queryClient.setQueryData(['event', event.id], e);
    },
  });

  const link =
    event.linkToken && config.data?.botUsername && config.data.miniAppShortName
      ? `https://t.me/${config.data.botUsername}/${config.data.miniAppShortName}?startapp=j_${event.linkToken}`
      : null;

  return (
    <>
      {/* Быстрые действия — плитками в ряд, а не тремя длинными кнопками. */}
      <div className="tool-grid">
        <button
          className="tool"
          disabled={poster.isPending}
          aria-label={l.poster}
          onClick={() => poster.mutate()}
        >
          <span className="tool-icon">
            <Icon name="megaphone" />
          </span>
          {copied === 'poster' ? t.manage.copied : l.toolPoster}
        </button>
        {rights.organizer && active && (
          <button
            className="tool"
            disabled={!link}
            aria-label={t.manage.copyLink}
            onClick={() => link && copy('link', link)}
          >
            <span className="tool-icon">
              <Icon name="link" />
            </span>
            {copied === 'link' ? t.manage.copied : l.toolLink}
          </button>
        )}
        {rights.organizer && (
          <button
            className="tool"
            aria-label={t.manage.duplicate}
            onClick={() => eventMutation.mutate(() => api.duplicateEvent(event.id))}
          >
            <span className="tool-icon">
              <Icon name="calendar" />
            </span>
            {l.toolDuplicate}
          </button>
        )}
      </div>
      <ErrorText error={poster.error} />

      {rights.notify && active && (
        <section className="card">
          <CardTitle icon="send">{l.broadcast}</CardTitle>
          <TextField
            label={l.broadcastText}
            placeholder={l.broadcastPlaceholder}
            multiline
            value={text}
            invalid={broadcastRequired.isMissing(l.broadcastText)}
            onChange={setText}
          />
          <MissingText missing={broadcastRequired.missing} />
          <button
            disabled={broadcast.isPending}
            onClick={() => broadcastRequired.check() && broadcast.mutate()}
          >
            {l.broadcastSend}
          </button>
          {broadcast.data && (
            <p className="success">
              {l.broadcastResult(broadcast.data.queued, broadcast.data.skipped)}
            </p>
          )}
          <ErrorText error={broadcast.error} />
        </section>
      )}

      {rights.organizer && active && event.status !== 'draft' && <Posts event={event} />}

      {rights.organizer && active && (
        <EventChat event={event} botUsername={config.data?.botUsername ?? null} />
      )}

      {rights.organizer && (
        <>
          <ErrorText error={eventMutation.error} />
          <div className="action-bar">
            {active && (
              <button
                className="danger"
                onClick={() => {
                  withConfirm(
                    t.manage.cancelConfirm,
                    () => eventMutation.mutate(() => api.cancelEvent(event.id)),
                    { title: t.manage.cancel, ok: t.confirm.delete },
                  );
                }}
              >
                {t.manage.cancel}
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}

/**
 * Чат события: бот присылает организатору кнопку «Выбрать или создать группу» (/start chat_<id>),
 * сам становится админом и рассылает участникам приглашения.
 */
function EventChat({ event, botUsername }: { event: EventDetails; botUsername: string | null }) {
  const connect = botUsername ? `https://t.me/${botUsername}?start=chat_${event.id}` : null;
  return (
    <section className="card">
      <CardTitle icon="chat">{t.manage.chat}</CardTitle>
      {event.chatLink ? (
        <>
          <span className="field-hint">{t.manage.chatConnectedHint}</span>
          <div className="action-bar">
            <button onClick={() => openTelegramUrl(event.chatLink!)}>{t.manage.chatOpen}</button>
            <button
              className="secondary"
              disabled={!connect}
              onClick={() => connect && openTelegramUrl(connect)}
            >
              {t.manage.chatReplace}
            </button>
          </div>
        </>
      ) : (
        <>
          <span className="field-hint">{t.manage.chatCreateHint}</span>
          <button disabled={!connect} onClick={() => connect && openTelegramUrl(connect)}>
            {t.manage.chatCreate}
          </button>
        </>
      )}
    </section>
  );
}

function Hosts({ event, staff }: { event: EventDetails; staff: StaffMember[] }) {
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const candidates = useQuery({
    queryKey: ['hosts', q],
    queryFn: () => api.hosts(q.trim()),
    enabled: adding,
  });
  const update = useMutation({
    mutationFn: (fn: () => Promise<Lineup>) => fn(),
    onSuccess: (fresh) => {
      haptic('success');
      queryClient.setQueryData(['lineup', event.id], fresh);
    },
  });

  return (
    <section className="card">
      <CardTitle icon="mic">{l.hosts}</CardTitle>
      {staff.map((m) => (
        <div key={m.userId} className="row host-row">
          <span className="grow stack-tight">
            <strong>
              {m.name}
              {m.username && <span className="hint"> @{m.username}</span>}
            </strong>
            <span className={m.status === 'declined' ? 'danger-text' : 'hint'}>
              {l.hostStatuses[m.status]}
            </span>
          </span>
          <button
            className="secondary"
            disabled={update.isPending}
            onClick={() => update.mutate(() => api.deleteStaff(event.id, m.userId))}
          >
            {l.removeHost}
          </button>
        </div>
      ))}
      {adding ? (
        <>
          <TextField label={l.hostSearch} value={q} onChange={setQ} />
          {candidates.data?.length === 0 && <p className="hint">{l.noHosts}</p>}
          {candidates.data
            ?.filter((h) => !staff.some((s) => s.userId === h.userId))
            .map((h) => (
              <button
                key={h.userId}
                className="secondary"
                onClick={() => {
                  setAdding(false);
                  // Ведущий только смотрит: прав на состав нет.
                  update.mutate(() =>
                    api.putStaff(event.id, h.userId, {
                      can_reorder: false,
                      can_mark_attendance: false,
                      can_call_reserve: false,
                      can_notify_lineup: false,
                    }),
                  );
                }}
              >
                {h.name}
                {h.username ? ` @${h.username}` : ''}
              </button>
            ))}
        </>
      ) : (
        <button className="secondary" onClick={() => setAdding(true)}>
          + {l.addHost}
        </button>
      )}
      <ErrorText error={update.error} />
    </section>
  );
}

/** Анонс в группы и каналы, куда организатор добавил бота (SPEC §7.4). */
function Posts({ event }: { event: EventDetails }) {
  const p = t.posts;
  const queryClient = useQueryClient();
  const chats = useQuery({ queryKey: ['myChats'], queryFn: api.myChats });
  const posts = useQuery({
    queryKey: ['posts', event.id],
    queryFn: () => api.eventPosts(event.id),
  });
  const config = useQuery({
    queryKey: ['authConfig'],
    queryFn: api.authConfig,
    staleTime: Infinity,
  });
  const [selected, setSelected] = useState<string[]>([]);
  const publish = useMutation({
    mutationFn: () => api.publishPosts(event.id, selected),
    onSuccess: (r) => {
      haptic(r.failed.length ? 'error' : 'success');
      setSelected([]);
      queryClient.setQueryData(['posts', event.id], r.posts);
    },
  });

  return (
    <section className="card">
      <CardTitle icon="megaphone">{p.title}</CardTitle>
      <p className="hint">{p.hint(config.data?.botUsername ?? '')}</p>
      {posts.data && posts.data.length > 0 && (
        <p className="success">
          {p.published}: {posts.data.map((x) => x.title).join(', ')}
        </p>
      )}
      {chats.data?.length === 0 && <p className="hint">{p.empty}</p>}
      {chats.data?.map((c) => (
        <label key={c.id} className="checkbox">
          <input
            type="checkbox"
            disabled={!c.botCanPost}
            checked={selected.includes(c.id)}
            onChange={() =>
              setSelected((s) => (s.includes(c.id) ? s.filter((x) => x !== c.id) : [...s, c.id]))
            }
          />
          <span>
            {c.title}
            {!c.botCanPost && <span className="hint"> · {p.noRights}</span>}
          </span>
        </label>
      ))}
      {chats.data && chats.data.length > 0 && (
        <button
          disabled={selected.length === 0 || publish.isPending}
          onClick={() => publish.mutate()}
        >
          {p.publish(selected.length)}
        </button>
      )}
      {publish.data && publish.data.failed.length > 0 && (
        <p className="error">{p.failed(publish.data.failed.length)}</p>
      )}
      <ErrorText error={publish.error ?? chats.error} />
    </section>
  );
}

/** «События, где я ведущий»: когда и где, и ответ на приглашение. */
export function HostingScreen() {
  const { data, error, isPending } = useQuery({ queryKey: ['hosting'], queryFn: api.hosting });
  return (
    <Screen title={t.hosting.title}>
      {isPending ? (
        <p className="hint">{t.loading}</p>
      ) : error ? (
        <ErrorText error={error} />
      ) : data.length === 0 ? (
        <Empty text={t.hosting.empty} icon="mic" />
      ) : (
        <div className="list">
          {data.map(({ event, status }) => (
            <section key={event.id} className="card">
              <EventCard e={event} to={`/events/${event.id}`} />
              <HostAnswer eventId={event.id} status={status} />
            </section>
          ))}
        </div>
      )}
    </Screen>
  );
}
