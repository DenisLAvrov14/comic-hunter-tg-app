import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ru } from '@standup/shared';
import { api } from '../api';
import { haptic, isApplePlatform, openExternal, withConfirm } from '../telegram';
import { BackButton, ErrorText, Screen } from '../ui';
import { Select } from '../select';

const t = ru.app;
const PROMO_KEY = 'standup.calendarPromoHiddenAt';
const PROMO_PAUSE_MS = 30 * 24 * 60 * 60 * 1000;

/** «Календари»: Google (подключение через окно Google) и подписка для Apple и остальных. */
export function CalendarsScreen() {
  return (
    <Screen title={t.calendars.title} back={<BackButton to="/more" />}>
      <p className="hint">{t.calendars.hint}</p>
      <GoogleSection />
      <FeedSection />
    </Screen>
  );
}

/** Подключён ли хоть один внешний календарь: Google или подписка, которую забирают. */
function useCalendarConnections() {
  const google = useQuery({ queryKey: ['google'], queryFn: api.google });
  const feed = useQuery({ queryKey: ['calendarFeed'], queryFn: api.calendarFeed });
  const loaded = google.isSuccess && feed.isSuccess;
  const connected = google.data?.status === 'active' || !!feed.data?.subscribed;
  return { google: google.data, feed: feed.data, loaded, connected };
}

function promoHidden() {
  try {
    const at = Number(localStorage.getItem(PROMO_KEY));
    return at > 0 && Date.now() - at < PROMO_PAUSE_MS;
  } catch {
    return false;
  }
}

/**
 * Предложение в «Моём календаре» подключить календарь телефона. Не показывается, если
 * календарь уже подключён; «Не сейчас» прячет его на месяц (дальше — «Ещё → Календари»).
 * На iPhone и Mac первым идёт Apple, на остальных — Google.
 */
export function CalendarPromo() {
  const { google, feed, loaded, connected } = useCalendarConnections();
  const [hidden, setHidden] = useState(promoHidden);
  if (!loaded || connected || hidden) return null;
  const p = t.calendars.promo;
  const googleUrl = google?.enabled ? google.connectUrl : null;
  const apple = feed && (
    <button
      key="apple"
      className={googleUrl && !isApplePlatform() ? 'secondary' : undefined}
      onClick={() => openExternal(feed.pageUrl)}
    >
      {p.apple}
    </button>
  );
  const gButton = googleUrl && (
    <button
      key="google"
      className={isApplePlatform() ? 'secondary' : undefined}
      onClick={() => openExternal(googleUrl)}
    >
      {p.google}
    </button>
  );
  return (
    <section className="card calendar-promo">
      <h2>{p.title}</h2>
      <p className="hint">{p.text}</p>
      <div className="stack">{isApplePlatform() ? [apple, gButton] : [gButton, apple]}</div>
      <button
        className="link-button calendar-promo-later"
        onClick={() => {
          try {
            localStorage.setItem(PROMO_KEY, String(Date.now()));
          } catch {
            // Хранилище недоступно — спрячем до перезапуска.
          }
          setHidden(true);
        }}
      >
        {p.later}
      </button>
    </section>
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
