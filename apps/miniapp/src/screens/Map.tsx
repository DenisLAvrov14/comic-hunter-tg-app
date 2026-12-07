import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ru, type MapEvent } from '@standup/shared';
import { api } from '../api';
import { useMe } from '../auth';
import { ComedianCardView } from '../comedian-card';
import { formatDateTime, todayLocal } from '../format';
import { haptic } from '../telegram';
import { CitySelect, Empty, ErrorText, Screen, useCities } from '../ui';
import { DateInput } from '../pickers';

const t = ru.app;
const m = t.map;

/**
 * «Карта» комика и организатора: все события города на дату. По нажатию раскрывается
 * состав, по нажатию на комика — его профиль.
 */
export function MapScreen() {
  const { me } = useMe();
  const { data: cities = [] } = useCities();
  const [city, setCity] = useState<number | null>(
    me.comedianProfile?.cityId ?? me.organizerProfile?.cityId ?? null,
  );
  const [date, setDate] = useState(todayLocal);
  const { data, error, isPending } = useQuery({
    queryKey: ['map', city, date],
    queryFn: () => api.map({ city: city ?? undefined, date }),
    enabled: date !== '',
  });
  const cityName = (id: number) => (city ? undefined : cities.find((c) => c.id === id)?.name);

  return (
    <Screen title={m.title}>
      <div className="fields">
        <CitySelect
          value={city}
          onChange={setCity}
          anyLabel={t.events.anyCity}
          onAny={() => setCity(null)}
        />
        <label>
          {m.date}
          <DateInput value={date} onChange={(v) => setDate(v)} />
        </label>
      </div>
      <p className="hint">{m.hint}</p>
      {isPending ? (
        <p className="hint">{t.loading}</p>
      ) : error ? (
        <ErrorText error={error} />
      ) : data.length === 0 ? (
        <Empty text={m.empty} icon="map" />
      ) : (
        <div className="list">
          {data.map((e) => (
            <MapEventItem key={e.id} e={e} city={cityName(e.venue.cityId)} />
          ))}
        </div>
      )}
    </Screen>
  );
}

function MapEventItem({ e, city }: { e: MapEvent; city?: string }) {
  const [open, setOpen] = useState(false);
  const [person, setPerson] = useState<string | null>(null);
  return (
    <section className={`map-event${open ? ' open' : ''}`}>
      <button
        className="map-event-head"
        aria-expanded={open}
        onClick={() => {
          haptic();
          setOpen(!open);
        }}
      >
        <span className="map-event-when">
          <span className="event-when">{formatDateTime(e.startsAt, e.timezone)}</span>
          <span className="chevron" aria-hidden="true">
            {open ? '▴' : '▾'}
          </span>
        </span>
        <strong className="map-event-title">{e.title}</strong>
        <span className="map-event-meta">
          <span className="hint">
            {e.venue.name}
            {city ? `, ${city}` : ''} · {t.formats[e.format]}
          </span>
          <span className="map-event-slots">
            {e.status !== 'recruiting' ? `${t.eventStatuses[e.status]} · ` : ''}
            {t.events.slots(e.acceptedCount, e.slotsCount)}
          </span>
        </span>
      </button>
      {open && (
        <div className="map-event-body">
          {e.lineup === null ? (
            <p className="hint">{m.lineupHidden}</p>
          ) : e.lineup.length === 0 ? (
            <p className="hint">{m.lineupEmpty}</p>
          ) : (
            <ol className="performers">
              {e.lineup.map((p) => (
                <li key={p.comedianId}>
                  <button
                    className={`performer${person === p.comedianId ? ' active' : ''}`}
                    aria-expanded={person === p.comedianId}
                    onClick={() => setPerson(person === p.comedianId ? null : p.comedianId)}
                  >
                    <span className="performer-pos">{p.position}</span>
                    {p.photoUrl ? (
                      <img className="avatar" src={p.photoUrl} alt="" />
                    ) : (
                      <span className="avatar avatar-letter" aria-hidden="true">
                        {p.stageName.trim().charAt(0).toUpperCase()}
                      </span>
                    )}
                    <span className="grow">{p.stageName}</span>
                    <span className="chevron" aria-hidden="true">
                      {person === p.comedianId ? '▴' : '▾'}
                    </span>
                  </button>
                  {person === p.comedianId && <ComedianCardView id={p.comedianId} />}
                </li>
              ))}
            </ol>
          )}
          <Link className="button-link secondary" to={`/events/${e.id}`}>
            {m.details}
          </Link>
        </div>
      )}
    </section>
  );
}
