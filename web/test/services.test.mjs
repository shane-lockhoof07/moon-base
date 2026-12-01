import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

globalThis.document = { baseURI: 'https://pi.example/moon-base/' };
const s = await import('../services.js');

const remote = { protocol: 'https:', hostname: 'pi.example' };
const local = { protocol: 'http:', hostname: 'localhost' };
const file = { protocol: 'file:', hostname: '' };
const reply = (status, body) => async url => {
  assert.equal(url, 'https://pi.example/moon-base/api/status');
  return { ok: status === 200, status, json: async () => body };
};

test('evaluateHost prefers the API verdict', () => {
  const h = { tempC: 90, memPct: 10, diskPct: 10, level: 'WARN', problems: ['Host collector not reporting'] };
  assert.deepEqual(s.evaluateHost(h), { level: 'WARN', problems: ['Host collector not reporting'] });
});

test('evaluateHost computes locally without a verdict, skipping nulls', () => {
  assert.equal(s.evaluateHost({ tempC: 85, memPct: null, diskPct: null }).level, 'CRIT');
  assert.deepEqual(s.evaluateHost({ tempC: null, memPct: null, diskPct: null }), { level: 'OK', problems: [] });
});

test('a live document is used as is', async () => {
  const doc = await s.fetchStatus({ fetchImpl: reply(200, { apps: [{ id: 'a' }], host: {} }), loc: remote });
  assert.equal(doc.live, true);
  assert.equal(doc.demo, false);
  assert.equal(doc.apps.length, 1);
  const demo = await s.fetchStatus({ fetchImpl: reply(200, { apps: [], demo: true }), loc: remote });
  assert.equal(demo.demo, true);
});

test('no API on a real host: an empty board, never made-up data', async () => {
  for (const f of [reply(500, {}), reply(200, { nope: 1 }), async () => { throw new Error('down'); }]) {
    const doc = await s.fetchStatus({ fetchImpl: f, loc: remote });
    assert.equal(doc.live, false);
    assert.equal(doc.demo, false);
    assert.deepEqual(doc.apps, []);
    assert.equal(doc.host.level, 'WARN');
  }
});

test('no API locally or from a file: demo data', async () => {
  for (const loc of [local, file]) {
    const doc = await s.fetchStatus({ fetchImpl: reply(502, {}), loc });
    assert.equal(doc.demo, true);
    assert.ok(doc.apps.length > 0);
    assert.equal(doc.drives.length, 2);
  }
});

test('esc escapes HTML', () => {
  assert.equal(s.esc(`<img src=x onerror="a('b')">&`), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  assert.equal(s.esc(null), '');
});

test('the CSP allows exactly the importmap in index.html', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const csp = readFileSync(new URL('../security-headers.conf', import.meta.url), 'utf8');
  const scripts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)];
  const inline = scripts.filter(m => !/\ssrc=/.test(m[1]));
  assert.equal(inline.length, 1, 'one inline script, the importmap');
  assert.match(inline[0][1], /type="importmap"/);
  const hash = createHash('sha256').update(inline[0][2]).digest('base64');
  assert.ok(csp.includes(`'sha256-${hash}'`), `security-headers.conf needs 'sha256-${hash}'`);
  assert.ok(!/https?:\/\//.test(inline[0][2]), 'the importmap must not point at a CDN');
});
