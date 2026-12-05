import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ru,
  selectableEventFormats,
  type AutoAcceptRule,
  type AutoAcceptRuleInput,
} from '@standup/shared';
import { api } from '../api';
import { useMe } from '../auth';
import { askWriteAccess, haptic, openExternal, withConfirm } from '../telegram';
import { BackButton, ErrorText, MainButton, Screen, TextField } from '../ui';
import { TimeInput } from '../pickers';
import { Select } from '../select';

const t = ru.app;
const s = t.settings;
const PRE_SHOW = [15, 30, 45, 60, 90];
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];

export function SettingsScreen() {
  const { me, setUser } = useMe();
  const [digestTime, setDigestTime] = useState(me.digestTime);
  const [preShow, setPreShow] = useState<number | null>(me.preShowMinutes);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function save() {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      setUser(await api.patchMe({ digestTime, preShowMinutes: preShow }));
      setSaved(true);
      haptic('success');
    } catch (e) {
      setError(e);
      haptic('error');
    } finally {
      setSaving(false);
    }
  }

  async function enableBot() {
    if (await askWriteAccess()) setUser(await api.patchMe({ writeAccessGranted: true }));
  }

  return (
    <Screen title={s.title} back={<BackButton to="/more" />}>
      {!me.botStarted && (
        <section className="card">
          <p className="hint">{s.botOff}</p>
          <button onClick={enableBot}>{t.onboarding.enableNotifications}</button>
        </section>
      )}
      <section className="card">
        <label>
          {s.digestTime}
          <TimeInput value={digestTime} onChange={(v) => setDigestTime(v)} />
          <span className="field-hint">{s.digestHint}</span>
        </label>
        <label>
          {s.preShow}
          <Select value={preShow ?? ''} onChange={(v) => setPreShow(v === '' ? null : Number(v))}>
            <option value="">{s.preShowOff}</option>
            {PRE_SHOW.map((m) => (
              <option key={m} value={m}>
                {s.minutes(m)}
              </option>
            ))}
          </Select>
        </label>
      </section>
      <ErrorText error={error} />
      {saved && <p className="success">{t.saved}</p>}
      {me.roles.includes('comedian') && (
        <>
          <RulesSection />
          <GoogleSection />
          <FeedSection />
        </>
      )}
      <MainButton text={t.save} loading={saving} disabled={!digestTime} onClick={save} />
    </Screen>
  );
}

/** Доверенные организаторы и правила автопринятия (SPEC §6.2). */
function RulesSection() {
  const queryClient = useQueryClient();
  const rules = useQuery({ queryKey: ['rules'], queryFn: api.rules });
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState('');
  const organizers = useQuery({
    queryKey: ['organizers', q],
    queryFn: () => api.organizers(q.trim()),
    enabled: adding,
  });
  const save = useMutation({
    mutationFn: ({ organizerId, body }: { organizerId: string; body: AutoAcceptRuleInput }) =>
      api.putRule(organizerId, body),
    onSuccess: (fresh) => {
      haptic('success');
      queryClient.setQueryData(['rules'], fresh);
    },
  });
  const remove = useMutation({
    mutationFn: (organizerId: string) => api.deleteRule(organizerId),
    onSuccess: (fresh) => queryClient.setQueryData(['rules'], fresh),
  });
  const r = t.rules;

  return (
    <section className="card">
      <h2>{r.title}</h2>
      <p className="hint">{r.hint}</p>
      {rules.data?.length === 0 && <p className="hint">{r.empty}</p>}
      {rules.data?.map((rule) => (
        <RuleEditor
          key={rule.organizerId}
          rule={rule}
          saving={save.isPending}
          onSave={(body) => save.mutate({ organizerId: rule.organizerId, body })}
          onRemove={() => remove.mutate(rule.organizerId)}
        />
      ))}
      {adding ? (
        <>
          <TextField label={r.search} value={q} onChange={setQ} />
          {organizers.data
            ?.filter((o) => !rules.data?.some((x) => x.organizerId === o.userId))
            .map((o) => (
              <button
                key={o.userId}
                className="secondary"
                onClick={() => {
                  setAdding(false);
                  save.mutate({ organizerId: o.userId, body: {} });
                }}
              >
                {o.name}
                {o.projectName ? ` · ${o.projectName}` : ''}
              </button>
            ))}
        </>
      ) : (
        <button className="secondary" onClick={() => setAdding(true)}>
          + {r.add}
        </button>
      )}
      <ErrorText error={save.error ?? remove.error} />
    </section>
  );
}

function toggle<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

function RuleEditor({
  rule,
  saving,
  onSave,
  onRemove,
}: {
  rule: AutoAcceptRule;
  saving: boolean;
  onSave: (body: AutoAcceptRuleInput) => void;
  onRemove: () => void;
}) {
  const r = t.rules;
  const [open, setOpen] = useState(false);
  const [d, setD] = useState({
    formats: rule.formats ?? [],
    weekdays: rule.weekdays ?? [],
    timeFrom: rule.timeFrom ?? '',
    timeTo: rule.timeTo ?? '',
    maxGigsPerDay: rule.maxGigsPerDay ? String(rule.maxGigsPerDay) : '',
  });
  const body = (enabled: boolean): AutoAcceptRuleInput => ({
    enabled,
    formats: d.formats.length ? d.formats : null,
    weekdays: d.weekdays.length ? d.weekdays : null,
    timeFrom: d.timeFrom || null,
    timeTo: d.timeTo || null,
    maxGigsPerDay: d.maxGigsPerDay ? Number(d.maxGigsPerDay) : null,
  });

  return (
    <div className="lineup-row">
      <div className="row">
        <strong className="grow">
          {rule.organizerName}
          {rule.projectName && <span className="hint"> · {rule.projectName}</span>}
        </strong>
        <button className="link-button" onClick={() => setOpen(!open)}>
          {open ? '▴' : '▾'}
        </button>
      </div>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={rule.enabled}
          disabled={saving}
          onChange={(e) => onSave(body(e.target.checked))}
        />
        <span>{r.enabled}</span>
      </label>
      {open && (
        <>
          <span className="field-label">{r.formats}</span>
          <div className="row wrap">
            {selectableEventFormats.map((f) => (
              <button
                key={f}
                className={d.formats.includes(f) ? 'chip active' : 'chip'}
                onClick={() => setD({ ...d, formats: toggle(d.formats, f) })}
              >
                {t.formats[f]}
              </button>
            ))}
          </div>
          <span className="field-label">{r.weekdays}</span>
          <div className="row wrap">
            {WEEKDAYS.map((w) => (
              <button
                key={w}
                className={d.weekdays.includes(w) ? 'chip active' : 'chip'}
                onClick={() => setD({ ...d, weekdays: toggle(d.weekdays, w) })}
              >
                {t.calendar.weekdays[w - 1]}
              </button>
            ))}
          </div>
          <div className="fields">
            <label>
              {r.timeFrom}
              <TimeInput value={d.timeFrom} onChange={(v) => setD({ ...d, timeFrom: v })} />
            </label>
            <label>
              {r.timeTo}
              <TimeInput value={d.timeTo} onChange={(v) => setD({ ...d, timeTo: v })} />
            </label>
          </div>
          <TextField
            label={r.maxPerDay}
            optional
            inputMode="numeric"
            value={d.maxGigsPerDay}
            onChange={(v) => setD({ ...d, maxGigsPerDay: v.replace(/\D/g, '') })}
          />
          <div className="action-bar">
            <button disabled={saving} onClick={() => onSave(body(rule.enabled))}>
              {r.save}
            </button>
            <button className="danger" onClick={onRemove}>
              {r.remove}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Google Календарь: подключение в одно окно Google, выбор календаря, занятость из Google.
 * Окно Google открывается в браузере; вернувшись в приложение, статус обновится сам.
 */
function GoogleSection() {
  const queryClient = useQueryClient();
  const g = t.google;
  const status = useQuery({
    queryKey: ['google'],
    queryFn: api.google,
    refetchOnWindowFocus: true,
    // Пока первая запись не дошла до Google — проверяем чаще.
    refetchInterval: (q) =>
      q.state.data?.status === 'active' && !q.state.data.syncedAt ? 3000 : false,
  });
  const s = status.data;
  const active = s?.status === 'active';
  const calendars = useQuery({
    queryKey: ['googleCalendars'],
    queryFn: api.googleCalendars,
    enabled: active,
  });
  const put = useMutation({
    mutationFn: api.putGoogle,
    onSuccess: (fresh) => {
      haptic('success');
      queryClient.setQueryData(['google'], fresh);
      void queryClient.invalidateQueries({ queryKey: ['calendar'] });
    },
  });
  const disconnect = useMutation({
    mutationFn: api.disconnectGoogle,
    onSuccess: (fresh) => {
      queryClient.setQueryData(['google'], fresh);
      queryClient.removeQueries({ queryKey: ['googleCalendars'] });
      void queryClient.invalidateQueries({ queryKey: ['calendar'] });
    },
  });
  if (!s?.enabled) return null;

  const connectUrl = s.connectUrl;
  const connectButton = connectUrl && (
    <>
      <button onClick={() => openExternal(connectUrl)}>{g.connect}</button>
      <p className="hint">{g.connectHint}</p>
    </>
  );

  return (
    <section className="card">
      <h2>{g.title}</h2>
      {!s.connected && (
        <>
          <p className="hint">{g.hint}</p>
          {connectButton}
        </>
      )}
      {s.connected && !active && (
        <>
          <p className="error">{g.revoked}</p>
          {connectButton}
        </>
      )}
      {active && (
        <>
          {s.email && <p className="hint">{g.connected(s.email)}</p>}
          <label>
            {g.target}
            <Select
              value={s.targetCalendarId ?? ''}
              onChange={(v) => v && put.mutate({ targetCalendarId: v })}
            >
              {!s.targetCalendarId && (
                <option value="" disabled>
                  {g.targetNone}
                </option>
              )}
              {(calendars.data ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              {/* Пока список не загружен — показываем текущий выбор. */}
              {!calendars.data && s.targetCalendarId && (
                <option value={s.targetCalendarId}>{s.targetCalendarName}</option>
              )}
            </Select>
            {s.targetCalendarId === 'own' && <span className="field-hint">{g.ownHint}</span>}
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={s.readBusy}
              disabled={put.isPending}
              onChange={(e) => put.mutate({ readBusy: e.target.checked })}
            />
            <span>{g.readBusy}</span>
          </label>
          <p className="hint">{g.readBusyHint}</p>
          {s.lastError ? (
            <p className="error">{s.lastError}</p>
          ) : (
            <p className="hint">
              {put.isPending || !s.syncedAt
                ? g.pending
                : g.syncedAt(
                    new Date(s.syncedAt).toLocaleTimeString('ru-RU', {
                      hour: '2-digit',
                      minute: '2-digit',
                    }),
                  )}
            </p>
          )}
          <button
            className="danger"
            disabled={disconnect.isPending}
            onClick={() =>
              withConfirm(g.disconnectConfirm, () => disconnect.mutate(), { title: g.disconnect })
            }
          >
            {g.disconnect}
          </button>
        </>
      )}
      <ErrorText error={status.error ?? calendars.error ?? put.error ?? disconnect.error} />
    </section>
  );
}

/**
 * Подписка на календарь (ICS) для Apple и остальных: кнопка открывает страницу, которая
 * на iPhone и Mac сразу передаёт подписку Календарю, — остаётся нажать «Подписаться».
 */
function FeedSection() {
  const queryClient = useQueryClient();
  const feed = useQuery({ queryKey: ['calendarFeed'], queryFn: api.calendarFeed });
  const [copied, setCopied] = useState(false);
  const rotate = useMutation({
    mutationFn: api.rotateCalendarFeed,
    onSuccess: (fresh) => {
      setCopied(false);
      queryClient.setQueryData(['calendarFeed'], fresh);
    },
  });
  const google = useQuery({ queryKey: ['google'], queryFn: api.google });
  const f = t.feed;
  const data = feed.data;
  return (
    <section className="card">
      <h2>{f.title}</h2>
      <p className="hint">{f.hint}</p>
      {data && (
        <>
          <button onClick={() => openExternal(data.pageUrl)}>{f.subscribe}</button>
          <p className="hint">{f.subscribeHint}</p>
          <code className="link">{data.url}</code>
          <div className="action-bar">
            <button
              className="secondary"
              onClick={() =>
                void navigator.clipboard?.writeText(data.url).then(() => {
                  setCopied(true);
                  haptic('success');
                })
              }
            >
              {copied ? f.copied : f.copy}
            </button>
          </div>
          <p className="hint">{f.iphone}</p>
          {/* Есть настоящее подключение Google — ручная подписка по ссылке только путает. */}
          {!google.data?.enabled && <p className="hint">{f.google}</p>}
          <button
            className="danger"
            onClick={() => {
              withConfirm(f.rotateConfirm, () => rotate.mutate(), { title: f.rotate });
            }}
          >
            {f.rotate}
          </button>
        </>
      )}
      <ErrorText error={feed.error ?? rotate.error} />
    </section>
  );
}
