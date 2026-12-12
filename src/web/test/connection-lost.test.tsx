/** The interruption screen offers a heading and one retry button, in both languages, and no way into the application. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleProvider } from '../../i18n';

Object.defineProperty(globalThis, 'location', { value: { origin: 'http://hub.test' }, configurable: true });
const { ConnectionLost } = await import('../connection-lost');
const { english, translations } = await import('../strings');

/** Renders the screen in the given language. */
function render(locale: 'ru' | 'en') {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => locale, setItem() {} }, configurable: true });
  return renderToStaticMarkup(<LocaleProvider><ConnectionLost retry={async () => false} /></LocaleProvider>);
}

test('Russian: heading "Нет соединения с сервером" and the single "Повторить подключение" button', () => {
  const html = render('ru');
  assert.match(html, /<h1[^>]*>Нет соединения с сервером<\/h1>/);
  assert.equal((html.match(/<button/g) ?? []).length, 1);
  assert.match(html, /<button[^>]*aria-disabled="false"[^>]*>[\s\S]*Повторить подключение<\/button>/);
});

test('English: the same structure', () => {
  const html = render('en');
  assert.match(html, /<h1[^>]*>No connection to the server<\/h1>/);
  assert.equal((html.match(/<button/g) ?? []).length, 1);
  assert.match(html, /Retry connection/);
});

test('there is no navigation, link, input, image or remote asset on the screen', () => {
  for (const locale of ['ru', 'en'] as const) {
    const html = render(locale);
    assert.doesNotMatch(html, /<(nav|a|input|select|textarea|img|iframe)[\s>]/);
    assert.doesNotMatch(html, /(src|href|srcset)=/, "no asset or link of any kind (the SVG namespace is not one)");
    assert.match(html, /<main[^>]*aria-labelledby="web-lost-title"/);
    assert.match(html, /aria-hidden="true"/, 'the icon is decorative');
  }
});

test('every string of the screen exists in both catalogs', () => {
  for (const key of ['Connection lost', 'Connection lost hint', 'Retry connection', 'Checking connection', 'Still no connection']) {
    assert.ok(translations[key] && english[key], key);
  }
});
