# Google Календарь: как получить ключи

Регистрация делается один раз на всё приложение, как бот в BotFather: Google должен знать,
какое приложение просит доступ к календарю, и куда возвращать человека после «Разрешить».
На выходе — два ключа: **Client ID** и **Client Secret**.

Адрес приложения ниже — временный `https://89-35-124-249.sslip.io`. После переезда на свой
домен в шагах 4 и 6 нужно будет поменять адрес.

## 1. Проект

1. Откройте [console.cloud.google.com](https://console.cloud.google.com) под своим аккаунтом Google.
2. Вверху слева — выбор проекта → **New project** → название `Stand Up Calendar` → **Create**.
   Убедитесь, что вверху выбран именно этот проект.

## 2. Включить Google Calendar API

**APIs & Services → Library** → найдите **Google Calendar API** → **Enable**.

## 3. Экран согласия (Google Auth Platform)

Меню слева → **Google Auth Platform** (или **APIs & Services → OAuth consent screen**) →
**Get started**:

- App name: `Stand Up Calendar`
- User support email: ваша почта
- Audience: **External**
- Contact information: ваша почта
- Согласиться с правилами → **Create**

## 4. Оформление (Branding)

- Application home page: `https://89-35-124-249.sslip.io`
- Application privacy policy link: `https://89-35-124-249.sslip.io/privacy.html`
- Authorized domains → **Add domain** → `sslip.io` (Google пишет «Missing domain: sslip.io»,
  пока его нет). Подтверждать владение в Search Console нужно только для проверки Google.
  Не даёт добавить — очистите обе ссылки выше и сохраните без них: в режиме тестирования
  они необязательны.
- Логотип пока не загружайте: с логотипом Google требует проверку бренда, а без неё
  приложение работает в режиме «до 100 пользователей» (шаг 7, вариант Б).

## 5. Разрешения (Data access)

**Data access → Add or remove scopes**, отметьте (можно вставить в поле «Manually add scopes»):

```
https://www.googleapis.com/auth/calendar.events
https://www.googleapis.com/auth/calendar.calendarlist.readonly
https://www.googleapis.com/auth/calendar.app.created
```

`openid` и `email` добавятся сами. → **Update** → **Save**.

## 6. Ключи (Clients)

**Clients → Create client**:

- Application type: **Web application**
- Name: `Stand Up Calendar`
- Authorized redirect URIs → **Add URI**:
  `https://89-35-124-249.sslip.io/api/v1/google/callback`
- **Create** → появятся **Client ID** и **Client Secret**. Скопируйте оба
  (секрет потом можно посмотреть в карточке клиента).

## 7. Кто может подключаться

Вариант А — **Testing** (по умолчанию). **Audience → Test users → Add users** — впишите
почты Google тех, кто будет пробовать (до 100). Остальным Google не даст подключиться.
Минус: в режиме Testing Google **выдаёт доступ на 7 дней** — потом в приложении появится
«Доступ отозван, подключите ещё раз».

Вариант Б — **In production** без проверки Google. **Audience → Publish app**. Подключиться
может кто угодно (до 100 человек), доступ не истекает, но в окне Google будет предупреждение
«Приложение не проверено» → нажать «Дополнительно» → «Перейти на сайт». Для теста на
знакомых комиках это нормально; для запуска на всех нужен свой домен и проверка Google.

## 8. На сервер

В `/opt/standup_calendar/.env` добавить три строки и перезапустить:

```
GOOGLE_CLIENT_ID=…
GOOGLE_CLIENT_SECRET=…
GOOGLE_TOKEN_KEY=<openssl rand -base64 48>
```

```sh
docker compose -f docker-compose.prod.yml up -d
```

`GOOGLE_TOKEN_KEY` — ключ шифрования токенов в базе. После запуска его не менять: иначе всем
придётся подключать Google заново. Без всех трёх строк интеграция просто выключена.
