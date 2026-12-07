import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ru, type OwnedVenue, type VenuePerson } from '@standup/shared';
import { api } from '../api';
import { formatDateTime } from '../format';
import { haptic, withConfirm } from '../telegram';
import { BackButton, ErrorText, Screen, TextField } from '../ui';

const t = ru.app;
const o = t.ownedVenues;

/** Как назвать человека: имя и @ник, если есть. */
const who = (p: { name: string; telegramUsername: string | null }) =>
  p.telegramUsername ? `${p.name} (@${p.telegramUsername})` : p.name;

const day = (iso: string) =>
  new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long' }).format(new Date(iso));

/**
 * Кабинет владельца площадки (владельцев назначает админ): кто из организаторов может ставить
 * события на его площадках — запросы доступа, представители, ближайшие события.
 */
export function OwnedVenuesScreen() {
  const venues = useQuery({ queryKey: ['ownedVenues'], queryFn: api.ownedVenues });
  return (
    <Screen title={o.title} back={<BackButton to="/more" />}>
      <p className="hint">{o.hint}</p>
      {venues.isPending ? (
        <p className="hint">{t.loading}</p>
      ) : (
        venues.data?.map((v) => <OwnedVenueCard key={v.venue.id} item={v} />)
      )}
      <ErrorText error={venues.error} />
    </Screen>
  );
}

function OwnedVenueCard({ item }: { item: OwnedVenue }) {
  const queryClient = useQueryClient();
  const venue = item.venue;
  const change = useMutation({
    mutationFn: (fn: () => Promise<OwnedVenue[]>) => fn(),
    onSuccess: (fresh) => {
      haptic('success');
      queryClient.setQueryData(['ownedVenues'], fresh);
      void queryClient.invalidateQueries({ queryKey: ['badges'] });
    },
    onError: () => haptic('error'),
  });
  const approve = (p: { id: string }) => change.mutate(() => api.addRepresentative(venue.id, p.id));
  const remove = (p: VenuePerson) =>
    withConfirm(
      o.removeConfirm(who(p), venue.name),
      () => change.mutate(() => api.removeRepresentative(venue.id, p.id)),
      { title: o.remove, ok: o.remove },
    );

  return (
    <section className="card">
      <h2>{venue.name}</h2>
      <p className="hint">
        {item.cityName} · {venue.address}
      </p>

      {item.requests.length > 0 && (
        <>
          <h3>
            {o.requests} <span className="count">{item.requests.length}</span>
          </h3>
          {item.requests.map((p) => (
            <div key={p.id} className="stack-tight owner-request">
              <strong>{who(p)}</strong>
              <span className="hint">
                {o.asked(day(p.since))}
                {p.contact ? ` · ${p.contact}` : ''}
              </span>
              <div className="action-bar">
                <button disabled={change.isPending} onClick={() => approve(p)}>
                  {o.approve}
                </button>
                <button
                  className="danger"
                  disabled={change.isPending}
                  onClick={() => change.mutate(() => api.removeRepresentative(venue.id, p.id))}
                >
                  {o.decline}
                </button>
              </div>
            </div>
          ))}
        </>
      )}

      <h3>{o.representatives}</h3>
      <p className="hint">{o.representativesHint}</p>
      {item.representatives.length === 0 && <p className="hint">{o.noRepresentatives}</p>}
      {item.representatives.map((p) => (
        <div key={p.id} className="row host-row">
          <span className="grow stack-tight">
            <strong>{who(p)}</strong>
            <span className="hint">{o.since(day(p.since))}</span>
          </span>
          <button className="secondary" disabled={change.isPending} onClick={() => remove(p)}>
            {o.remove}
          </button>
        </div>
      ))}
      <AddRepresentative
        item={item}
        busy={change.isPending}
        onAdd={(p) => change.mutate(() => api.addRepresentative(venue.id, p.id))}
      />
      <ErrorText error={change.error} />

      <h3>{o.events}</h3>
      {item.events.length === 0 ? (
        <p className="hint">{o.noEvents}</p>
      ) : (
        <div className="list">
          {item.events.map((e) => (
            <Link key={e.id} className="event-card" to={`/events/${e.id}`}>
              <span className="event-when">{formatDateTime(e.startsAt, venue.timezone)}</span>
              <strong>{e.title}</strong>
              <span className="hint">{e.organizerName}</span>
            </Link>
          ))}
        </div>
      )}

      <Link className="button-link secondary" to="/venues">
        {o.editCard}
      </Link>
    </section>
  );
}

/** Поиск организатора по имени или @нику и добавление в представители. */
function AddRepresentative({
  item,
  busy,
  onAdd,
}: {
  item: OwnedVenue;
  busy: boolean;
  onAdd: (p: { id: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const query = q.trim();
  const found = useQuery({
    queryKey: ['venueCandidates', query],
    queryFn: () => api.venueCandidates(query),
    enabled: open && query.length >= 2,
  });
  if (!open) {
    return (
      <button className="secondary" onClick={() => setOpen(true)}>
        + {o.add}
      </button>
    );
  }
  const already = new Set(item.representatives.map((p) => p.id));
  return (
    <div className="stack">
      <TextField label={o.search} hint={o.searchHint} value={q} onChange={setQ} />
      {query.length >= 2 &&
        (found.isPending ? (
          <p className="hint">{t.loading}</p>
        ) : found.data?.length === 0 ? (
          <p className="hint">{o.searchEmpty}</p>
        ) : (
          found.data?.map((p) => (
            <div key={p.id} className="row host-row">
              <span className="grow">{who(p)}</span>
              {already.has(p.id) ? (
                <span className="hint">{o.already}</span>
              ) : (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() => {
                    onAdd(p);
                    setOpen(false);
                    setQ('');
                  }}
                >
                  {o.addButton}
                </button>
              )}
            </div>
          ))
        ))}
      <ErrorText error={found.error} />
      <button className="secondary" onClick={() => setOpen(false)}>
        {t.venues.cancel}
      </button>
    </div>
  );
}
