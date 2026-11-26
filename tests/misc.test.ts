import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, makeClock } from '../src/config.ts';
import { esc, html, join, raw } from '../src/web/html.ts';
import { columnChart, hBars } from '../src/web/charts.ts';
import { parseCookies } from '../src/web/cookies.ts';
import { id, int, str } from '../src/web/forms.ts';

describe('html templating', () => {
  it('escapes interpolated values and keeps raw markup', () => {
    assert.equal(
      html`<p>${'<b>"x"</b> & \'y\''}</p>`.value,
      '<p>&lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; &#39;y&#39;</p>',
    );
    assert.equal(html`<i>${raw('<b>ok</b>')}</i>`.value, '<i><b>ok</b></i>');
  });
  it('flattens arrays and drops null, undefined and false', () => {
    assert.equal(html`${[html`<a>1</a>`, 'x<', null, undefined, false]}`.value, '<a>1</a>x&lt;');
    assert.equal(join([html`a`, html`b`], '-').value, 'a-b');
    assert.equal(esc(0), '0');
  });
  it('does not double-escape nested templates', () => {
    const inner = html`<b>${'<'}</b>`;
    assert.equal(html`<p>${inner}</p>`.value, '<p><b>&lt;</b></p>');
  });
});

describe('charts', () => {
  it('draws bars as accessible SVG with titles and no inline style', () => {
    const svg = columnChart(
      [
        { label: 'Form 1', value: 12 },
        { label: 'Form <2>', value: 30 },
      ],
      { title: 'Loans' },
    ).value;
    assert.match(svg, /role="img"/);
    assert.match(svg, /<title id="c\d+-t">Loans<\/title>/);
    assert.ok(svg.includes('Form &lt;2&gt;'));
    assert.ok(!/style=/.test(svg));
    assert.equal((svg.match(/class="bar"/g) ?? []).length, 2);
  });
  it('scales horizontal bars to the largest value', () => {
    const svg = hBars(
      [
        { label: 'A', value: 10 },
        { label: 'B', value: 5 },
      ],
      { title: 't' },
    ).value;
    const widths = [...svg.matchAll(/class="bar"[^>]*width="([\d.]+)"/g)].map((m) => Number(m[1]));
    assert.ok(Math.abs((widths[0] as number) / 2 - (widths[1] as number)) < 0.2);
  });
  it('copes with no data', () => assert.match(columnChart([], { title: 'Empty' }).value, /<svg/));
});

describe('config and clock', () => {
  it('has safe defaults and reads the environment', () => {
    const c = loadConfig({});
    assert.equal(c.host, '127.0.0.1');
    assert.equal(c.metadataMode, 'off');
    assert.equal(c.secureCookies, false);
    assert.equal(c.todayOverride, null);
    const d = loadConfig({
      PORT: '4261',
      MAKTABA_TODAY: '2026-09-22',
      MAKTABA_SECURE_COOKIES: '1',
      MAKTABA_METADATA: 'OpenLibrary',
    });
    assert.equal(d.port, 4261);
    assert.equal(d.todayOverride, '2026-09-22');
    assert.equal(d.metadataMode, 'openlibrary');
    assert.equal(d.secureCookies, true);
  });
  it('rejects bad values', () => {
    assert.throws(() => loadConfig({ PORT: 'abc' }));
    assert.throws(() => loadConfig({ PORT: '70000' }));
    assert.throws(() => loadConfig({ MAKTABA_TODAY: '22/09/2026' }));
  });
  it('uses the override for today', () =>
    assert.equal(makeClock('2026-09-22').today(), '2026-09-22'));
});

describe('request parsing', () => {
  it('parses cookies, ignoring malformed ones', () => {
    assert.deepEqual(parseCookies('a=1; b=hello%20world; c=%E0%A4%A; d'), {
      a: '1',
      b: 'hello world',
    });
    assert.deepEqual(parseCookies(undefined), {});
  });
  it('reads form fields defensively', () => {
    const b = { a: ' x ', n: '42', bad: '4x', arr: ['first', 'second'], obj: { x: 1 } };
    assert.equal(str(b, 'a'), 'x');
    assert.equal(str(b, 'arr'), 'first');
    assert.equal(str(b, 'obj'), '');
    assert.equal(str(b, 'missing'), '');
    assert.equal(str({ s: 'abcdef' }, 's', 3), 'abc');
    assert.equal(int(b, 'n'), 42);
    assert.equal(int(b, 'bad'), null);
    assert.equal(id('12'), 12);
    assert.equal(id('12; DROP'), null);
    assert.equal(id(undefined), null);
  });
});
