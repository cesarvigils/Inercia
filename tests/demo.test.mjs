// The demo must never be what customers get, and must answer everything the
// site asks for.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.__dirname ??= path.resolve(import.meta.dirname, '..');

const { isDemo } = await import('../vite.config.js');
const { approveAll, handle } = await import('../demo/api.js');
const { state } = await import('../demo/store.js');

const call = (method, url, body) => handle(method, new URL(url, 'http://demo.test'), body);

test('only the demo branch (or npm run demo) is the demo, never production', () => {
  const vercel = (env, ref) => ({ VERCEL_ENV: env, VERCEL_GIT_COMMIT_REF: ref });
  assert.equal(isDemo('production', vercel('preview', 'demo')), true);
  assert.equal(isDemo('production', vercel('preview', 'claude/something')), false);
  assert.equal(isDemo('production', vercel('production', 'demo')), false);
  assert.equal(isDemo('demo', vercel('production', 'main')), false);
  assert.equal(isDemo('production', {}), false);
  assert.equal(isDemo('demo', {}), true);
});

test('the demo answers every /api route the open pages use', () => {
  const source = fs.readFileSync(new URL('../demo/api.js', import.meta.url), 'utf8');
  const closed = /subscription\/(cancel|create|upgrade|activate)/;   // memberships are off
  const files = fs.readdirSync(new URL('../js', import.meta.url), { recursive: true }).filter((file) => file.endsWith('.js'));
  for (const file of files) {
    const text = fs.readFileSync(new URL(`../js/${file}`, import.meta.url), 'utf8');
    for (const [, route] of text.matchAll(/['"`](\/api\/[a-z/-]+)/g)) {
      if (!closed.test(route)) assert.ok(source.includes(` ${route}'`), `${route} (js/${file})`);
    }
  }
});

test('book, free booking, card and approval', () => {
  state.current = 'demo';
  const { days } = call('GET', '/api/reservations/calendar?duration=1');
  const day = days.findLast((item) => item.status === 'available');
  const time = day.hours.find((hour) => hour.available).time;
  const free = () => call('GET', `/api/reservations/availability?date=${day.date}&time=${time}&duration=1`).rigs.filter((rig) => rig.available);
  const rig = free()[0].id;
  const booking = { date: day.date, time, duration: 1, rigIds: [rig] };

  assert.throws(() => call('POST', '/api/reservations/create', { ...booking, payment: 'efectivo' }), /miembros/);
  assert.throws(() => call('POST', '/api/reservations/create', { ...booking, payment: 'transferencia', promoCode: 'GRATIS' }), /no tiene costo/);

  const done = call('POST', '/api/reservations/create', { ...booking, payment: 'efectivo', promoCode: 'gratis' });
  assert.equal(done.pricing.total, 0);
  assert.ok(!free().some((item) => item.id === rig), 'taken now');
  assert.throws(() => call('POST', '/api/reservations/create', { ...booking, payment: 'transferencia' }), /acaba de ser reservado/);

  const next = free()[0].id;
  const order = call('POST', '/api/paypal/create-order', { ...booking, rigIds: [next] });
  assert.equal(call('POST', '/api/paypal/capture-order', order).status, 'approved');

  assert.ok(approveAll() >= 1);
  assert.equal(call('GET', '/api/reservations/mine').reservations.find((item) => item.id === done.id).status, 'approved');

  state.current = null;
  assert.throws(() => call('GET', '/api/reservations/mine'), /iniciar sesión/);
});
