import { useRef, useState, type ChangeEvent } from 'react';
import { PHOTO_LIMIT, PHOTO_MAX_BYTES, ru, type Me, type UserRole } from '@standup/shared';
import { api } from '../api';
import { useMe } from '../auth';
import {
  ComedianFields,
  OrganizerFields,
  RolePicker,
  comedianDraft,
  comedianInput,
  comedianRequired,
  organizerDraft,
  organizerInput,
  organizerRequired,
} from '../forms';
import { haptic } from '../telegram';
import {
  Avatar,
  BackButton,
  CardTitle,
  ErrorText,
  MainButton,
  MissingText,
  Screen,
  useCities,
  useRequired,
} from '../ui';

const t = ru.app;

/** Сохранение формы: флаг загрузки, ошибка и короткое «Сохранено». */
function useSave(setUser: (u: Me) => void) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function run(action: () => Promise<Me>) {
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      setUser(await action());
      setSaved(true);
      haptic('success');
    } catch (e) {
      setError(e);
      haptic('error');
    } finally {
      setSaving(false);
    }
  }

  const fail = (message: string) => {
    setError(message);
    haptic('error');
  };

  return { saving, saved, error, run, fail };
}

/** Шапка профиля: крупная аватарка, имя, роль с городом и короткие факты плашками. */
function ProfileHero({
  name,
  photo,
  role,
  cityId,
  facts,
}: {
  name: string;
  photo: string | null;
  role: string;
  cityId: number | null;
  facts: string[];
}) {
  const { data: cities = [] } = useCities();
  const city = cities.find((c) => c.id === cityId)?.name;
  if (!name.trim()) return null;
  return (
    <section className="profile-hero">
      <Avatar url={photo} name={name} />
      <div className="profile-hero-text">
        <strong>{name}</strong>
        <span className="hint">{city ? `${role} · ${city}` : role}</span>
        {facts.length > 0 && (
          <span className="event-tags">
            {facts.map((f) => (
              <span key={f} className="tag">
                {f}
              </span>
            ))}
          </span>
        )}
      </div>
    </section>
  );
}

export function ComedianProfileScreen() {
  const { me, setUser } = useMe();
  const [draft, setDraft] = useState(() => comedianDraft(me));
  const save = useSave(setUser);
  const required = useRequired(comedianRequired(draft));

  return (
    <Screen title={t.profile.title} back={<BackButton to="/more" />}>
      {me.comedianProfile && (
        <ProfileHero
          name={me.comedianProfile.stageName}
          photo={me.comedianProfile.photos[0]?.previewUrl ?? null}
          role={t.roles.comedian}
          cityId={me.comedianProfile.cityId}
          facts={[
            me.comedianProfile.startedYear !== null &&
              t.invite.since(me.comedianProfile.startedYear),
            me.comedianProfile.gigsPerMonth !== null &&
              t.invite.perMonth(me.comedianProfile.gigsPerMonth),
          ].filter((x): x is string => typeof x === 'string')}
        />
      )}
      <section className="card">
        <ComedianFields draft={draft} onChange={setDraft} full missing={required.missing} />
      </section>
      {me.comedianProfile && <Photos me={me} setUser={setUser} />}
      <MissingText missing={required.missing} />
      <ErrorText error={save.error} />
      {save.saved && <p className="success">{t.saved}</p>}
      <MainButton
        text={t.save}
        loading={save.saving}
        onClick={() => {
          if (required.check()) void save.run(() => api.putComedianProfile(comedianInput(draft)));
        }}
      />
    </Screen>
  );
}

function Photos({ me, setUser }: { me: Me; setUser: (u: Me) => void }) {
  const photos = me.comedianProfile?.photos ?? [];
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      setUser(await api.me());
    } catch (e) {
      setError(e);
      haptic('error');
    } finally {
      setBusy(false);
    }
  }

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > PHOTO_MAX_BYTES) {
      setError(t.profile.photosHint(PHOTO_LIMIT));
      return;
    }
    void act(() => api.uploadPhoto(file));
  }

  return (
    <section className="card">
      <CardTitle icon="camera">{t.profile.photos}</CardTitle>
      <p className="hint">{t.profile.photosHint(PHOTO_LIMIT)}</p>
      {photos.length > 0 && (
        <div className="photos">
          {photos.map((p) => (
            <figure key={p.id}>
              <img src={p.previewUrl} alt="" loading="lazy" />
              <button
                className="icon-button"
                aria-label={t.delete}
                disabled={busy}
                onClick={() => act(() => api.deletePhoto(p.id))}
              >
                ✕
              </button>
            </figure>
          ))}
        </div>
      )}
      <input ref={input} type="file" accept="image/*" hidden onChange={onFile} />
      {photos.length < PHOTO_LIMIT && (
        <button className="secondary" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? t.profile.uploading : `+ ${t.profile.addPhoto}`}
        </button>
      )}
      <ErrorText error={error} />
    </section>
  );
}

export function OrganizerProfileScreen() {
  const { me, setUser } = useMe();
  const [draft, setDraft] = useState(() => organizerDraft(me));
  const save = useSave(setUser);
  const required = useRequired(organizerRequired(draft));

  return (
    <Screen title={t.organizer.title} back={<BackButton to="/more" />}>
      {me.organizerProfile && (
        <ProfileHero
          name={me.organizerProfile.displayName}
          photo={null}
          role={t.roles.organizer}
          cityId={me.organizerProfile.cityId}
          facts={me.organizerProfile.projectName ? [me.organizerProfile.projectName] : []}
        />
      )}
      <section className="card">
        <OrganizerFields draft={draft} onChange={setDraft} full missing={required.missing} />
      </section>
      <MissingText missing={required.missing} />
      <ErrorText error={save.error} />
      {save.saved && <p className="success">{t.saved}</p>}
      <MainButton
        text={t.save}
        loading={save.saving}
        onClick={() => {
          if (required.check())
            void save.run(() => api.putOrganizerProfile(organizerInput(draft, true)));
        }}
      />
    </Screen>
  );
}

export function RolesScreen() {
  const { me, setUser } = useMe();
  const [roles, setRoles] = useState<UserRole[]>(me.roles);
  const save = useSave(setUser);

  return (
    <Screen title={t.rolesScreen.title} back={<BackButton to="/more" />}>
      <RolePicker value={roles} onChange={setRoles} />
      <ErrorText error={save.error} />
      {save.saved && <p className="success">{t.saved}</p>}
      <MainButton
        text={t.save}
        loading={save.saving}
        onClick={() =>
          roles.length === 0 ? save.fail(t.chooseRole) : save.run(() => api.putRoles(roles))
        }
      />
    </Screen>
  );
}
