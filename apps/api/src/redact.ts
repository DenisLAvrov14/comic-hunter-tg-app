/** Адрес для логов: токены ленты календаря, ссылок записи и код Google заменены на ***. */
export function redactUrl(url: string): string {
  return url
    .replace(/^(\/cal\/)[^?]*/, '$1***')
    .replace(/^(\/api\/v1\/events\/by-link\/)[^/?]*/, '$1***')
    .replace(/^(\/api\/v1\/google\/callback)\?.*/, '$1?***');
}
