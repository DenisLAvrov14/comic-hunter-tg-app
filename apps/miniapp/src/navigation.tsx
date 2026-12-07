import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ru, userRoles, type Badges, type UserRole } from '@standup/shared';
import { api, setToken } from './api';
import { useMe } from './auth';
import { haptic, withConfirm } from './telegram';
import { ErrorText, Screen } from './ui';
import { Icon, type IconName } from './icons';

const t = ru.app;
const ROLE_KEY = 'standup.activeRole';

// Контуры значков, рисуются по одному шаблону в Icon.

/** Какой счётчик из /me/badges показывать на вкладке; more — сумма для «Ещё». */
type BadgeKey = keyof Badges | 'more';

const badgeCount = (b: Badges | undefined, key: BadgeKey) =>
  !b ? 0 : key === 'more' ? b.admin + b.venueRequests : b[key];

interface Tab {
  path: string;
  label: string;
  icon: IconName;
  badge?: BadgeKey;
}

// Профиль — в «Ещё», его место заняла «Карта».
const TABS: Record<UserRole, Tab[]> = {
  comedian: [
    { path: '/calendar', label: t.tabs.calendar, icon: 'calendar' },
    { path: '/open', label: t.tabs.open, icon: 'search' },
    { path: '/inbox', label: t.tabs.inbox, icon: 'inbox', badge: 'inbox' },
    { path: '/map', label: t.tabs.map, icon: 'map' },
  ],
  organizer: [
    { path: '/my-events', label: t.tabs.events, icon: 'mic', badge: 'events' },
    { path: '/comedians', label: t.tabs.comedians, icon: 'people' },
    { path: '/venues', label: t.tabs.venues, icon: 'pin' },
    { path: '/map', label: t.tabs.map, icon: 'map' },
  ],
  host: [{ path: '/hosting', label: t.tabs.hosting, icon: 'mic', badge: 'hosting' }],
};

/** Счётчик роли в переключателе: что ждёт ответа на её вкладках. */
const roleBadge = (role: UserRole, b: Badges | undefined) =>
  TABS[role].reduce((n, tab) => n + (tab.badge ? badgeCount(b, tab.badge) : 0), 0);

/** Счётчики «как непрочитанные»: опрос раз в 30 секунд и при возврате в приложение. */
export function useBadges() {
  return useQuery({
    queryKey: ['badges'],
    queryFn: api.badges,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
}

function Count({ n, className }: { n: number; className: string }) {
  if (n <= 0) return null;
  return <span className={className}>{n > 99 ? '99+' : n}</span>;
}
// На «Ещё» — площадки на проверке (админам) и запросы доступа к своим площадкам (владельцам).
const MORE_TAB: Tab = { path: '/more', label: t.tabs.more, icon: 'more', badge: 'more' };

const tabsOf = (role: UserRole | null): Tab[] => [...(role ? TABS[role] : []), MORE_TAB];

function readStoredRole(): string | null {
  try {
    return localStorage.getItem(ROLE_KEY);
  } catch {
    return null;
  }
}

function storeRole(role: UserRole) {
  try {
    localStorage.setItem(ROLE_KEY, role);
  } catch {
    // Без хранилища выбор просто не переживёт перезапуск.
  }
}

const ActiveRoleContext = createContext<{
  active: UserRole | null;
  setActive: (role: UserRole) => void;
} | null>(null);

export function useActiveRole() {
  const value = useContext(ActiveRoleContext);
  if (!value) throw new Error('useActiveRole вне ActiveRoleProvider');
  return value;
}

/** Роль, чьё меню сейчас открыто. Выбор хранится на устройстве. */
export function ActiveRoleProvider({ children }: { children: ReactNode }) {
  const { me } = useMe();
  const [stored, setStored] = useState(readStoredRole);
  const value = useMemo(
    () => ({
      active:
        me.roles.find((r) => r === stored) ?? userRoles.find((r) => me.roles.includes(r)) ?? null,
      setActive: (role: UserRole) => {
        storeRole(role);
        setStored(role);
      },
    }),
    [me.roles, stored],
  );
  return <ActiveRoleContext.Provider value={value}>{children}</ActiveRoleContext.Provider>;
}

function RoleSwitch() {
  const { me } = useMe();
  const { active, setActive } = useActiveRole();
  const navigate = useNavigate();
  const badges = useBadges();
  return (
    <div className="tabs role-switch" aria-label={t.rolesScreen.title}>
      {userRoles
        .filter((role) => me.roles.includes(role))
        .map((role) => (
          <button
            key={role}
            className={role === active ? 'tab active' : 'tab'}
            aria-pressed={role === active}
            onClick={() => {
              if (role === active) return;
              haptic();
              setActive(role);
              navigate(tabsOf(role)[0]!.path, { replace: true });
            }}
          >
            {t.roles[role]}
            {role !== active && <Count n={roleBadge(role, badges.data)} className="role-badge" />}
          </button>
        ))}
    </div>
  );
}

function TabBar({ tabs }: { tabs: Tab[] }) {
  const { pathname } = useLocation();
  const badges = useBadges();
  return (
    <nav className="tabbar">
      <div className="tabbar-inner">
        {tabs.map((tab) => (
          <Link
            key={tab.path}
            to={tab.path}
            replace
            className={tab.path === pathname ? 'tabbar-item active' : 'tabbar-item'}
            aria-current={tab.path === pathname ? 'page' : undefined}
          >
            <Icon name={tab.icon} />
            <span className="tabbar-label">{tab.label}</span>
            {tab.badge && <Count n={badgeCount(badges.data, tab.badge)} className="tabbar-badge" />}
          </Link>
        ))}
      </div>
    </nav>
  );
}

/** Вкладки и переключатель роли; на вложенных экранах их нет, там работает «Назад». */
export function AppShell({ children }: { children: ReactNode }) {
  const { me } = useMe();
  const { pathname } = useLocation();
  const { active, setActive } = useActiveRole();
  const tabs = tabsOf(active);
  const onTab = tabs.some((tab) => tab.path === pathname);

  // Переход по ссылке на вкладку другой роли. Площадки комик открывает из «Ещё», «Карта»
  // есть у двух ролей — роль не меняется.
  useEffect(() => {
    if (onTab || pathname === '/venues' || pathname === '/map') return;
    const role = me.roles.find((r) => TABS[r].some((tab) => tab.path === pathname));
    if (role) setActive(role);
  }, [onTab, pathname, me.roles, setActive]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);

  return (
    <div className={onTab ? 'with-tabbar' : undefined}>
      {onTab && me.roles.length > 1 && <RoleSwitch />}
      {children}
      {onTab && <TabBar tabs={tabs} />}
    </div>
  );
}

/** Главная: первая вкладка выбранной роли. */
export function RoleHome() {
  const { active } = useActiveRole();
  return <Navigate to={tabsOf(active)[0]!.path} replace />;
}

/** Пункт меню «Ещё»: иконка в круге, подпись, счётчик и стрелка. */
function MenuLink({
  to,
  icon,
  label,
  count = 0,
}: {
  to: string;
  icon: IconName;
  label: string;
  count?: number;
}) {
  return (
    <Link to={to} className="menu-link">
      <span className="menu-icon">
        <Icon name={icon} />
      </span>
      <span className="grow">{label}</span>
      <Count n={count} className="menu-badge" />
    </Link>
  );
}

export function MoreScreen() {
  const { active } = useActiveRole();
  const { me } = useMe();
  const badges = useBadges();
  const remove = useMutation({
    mutationFn: api.deleteMe,
    onSuccess: () => {
      setToken(null);
      try {
        localStorage.clear();
      } catch {
        // Хранилище недоступно — чистить нечего.
      }
      haptic('success');
    },
    onError: () => haptic('error'),
  });
  if (remove.isSuccess) {
    return (
      <Screen title={t.account.delete}>
        <p>{t.account.deleted}</p>
      </Screen>
    );
  }
  return (
    <Screen title={t.tabs.more}>
      <nav className="list">
        {me.roles.includes('comedian') && (
          <MenuLink to="/profile" icon="mic" label={t.menu.profile} />
        )}
        {me.roles.includes('comedian') && (
          <MenuLink to="/calendars" icon="sync" label={t.menu.calendars} />
        )}
        {me.roles.includes('organizer') && (
          <MenuLink to="/organizer" icon="briefcase" label={t.menu.organizerProfile} />
        )}
        {me.ownedVenues > 0 && (
          <MenuLink
            to="/my-venues"
            icon="building"
            label={t.menu.ownedVenues}
            count={badges.data?.venueRequests ?? 0}
          />
        )}
        {active !== 'organizer' && <MenuLink to="/venues" icon="pin" label={t.menu.venues} />}
        <MenuLink to="/settings" icon="bell" label={t.menu.notifications} />
        <MenuLink to="/roles" icon="swap" label={t.menu.roles} />
        {me.isAdmin && (
          <MenuLink
            to="/admin"
            icon="shield"
            label={t.menu.admin}
            count={badges.data?.admin ?? 0}
          />
        )}
      </nav>
      <section className="account-delete">
        <button
          type="button"
          className="danger"
          disabled={remove.isPending}
          onClick={() => {
            // Что удалится — объясняем в подтверждении, а не постоянным текстом на экране.
            withConfirm(
              `${t.account.deleteHint}\n\n${t.account.deleteConfirm}`,
              () => remove.mutate(),
              {
                title: t.account.delete,
                ok: t.confirm.delete,
              },
            );
          }}
        >
          {t.account.delete}
        </button>
        {remove.isError && <ErrorText error={remove.error} />}
      </section>
    </Screen>
  );
}
