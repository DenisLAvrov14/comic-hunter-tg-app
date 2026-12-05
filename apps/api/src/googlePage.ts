import { ru } from '@standup/shared';

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Страница после окна Google: «подключено» или что пошло не так, и кнопка назад в Telegram. */
export function buildGooglePage(p: {
  title: string;
  text: string;
  back: string | null;
  ok: boolean;
}): string {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(p.title)}</title>
<style>
:root { color-scheme: dark; }
body { margin: 0; padding: 48px 16px; background: #0e0e0e; color: #f4f4f2; font: 16px/1.45 -apple-system, system-ui, sans-serif; }
main { max-width: 420px; margin: 0 auto; display: grid; gap: 14px; }
.mark { width: 56px; height: 56px; border-radius: 50%; display: grid; place-items: center; font-size: 28px; background: ${p.ok ? '#e4f26b' : '#f2877b'}; color: #121212; }
h1 { margin: 4px 0 0; font-size: 28px; font-weight: 500; letter-spacing: -0.02em; }
p { margin: 0; color: #8b8b8b; }
a.button { display: block; margin-top: 8px; padding: 14px; border-radius: 999px; background: #e4f26b; color: #121212; text-align: center; text-decoration: none; font-weight: 600; }
</style>
</head>
<body>
<main>
<div class="mark">${p.ok ? '✓' : '!'}</div>
<h1>${escape(p.title)}</h1>
<p>${escape(p.text)}</p>
${p.back ? `<a class="button" href="${escape(p.back)}">${escape(ru.google.page.back)}</a>` : ''}
</main>
</body>
</html>
`;
}
