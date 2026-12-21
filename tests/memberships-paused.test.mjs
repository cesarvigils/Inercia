// Memberships paused (MEMBERSHIPS_OPEN = false in lib/features.js): nobody can
// subscribe or upgrade, and the pages stop linking to /suscripcion, but
// current members keep their status, cash payment and way to cancel.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mock } from 'node:test';
import { createFakeFirestore, createFakeReqRes, mockFirebaseAdmin } from './helpers/fake-firestore.mjs';

process.env.PAYPAL_CLIENT_ID = 'client';
process.env.PAYPAL_CLIENT_SECRET = 'secret';
process.env.PAYPAL_MEMBERSHIP_PLAN_ID = 'P-GOLD,P-ZAFIRO';

const paypalCalls = [];
let subscriptionStatus = 'ACTIVE';

globalThis.fetch = async (url) => {
  const { pathname } = new URL(url);
  const reply = (status, body) => ({ ok: status < 300, status, async json() { return body; } });
  if (pathname === '/v1/oauth2/token') return reply(200, { access_token: 'token' });
  paypalCalls.push(pathname);
  if (pathname.endsWith('/cancel')) { subscriptionStatus = 'CANCELLED'; return reply(204, {}); }
  if (pathname.startsWith('/v1/billing/subscriptions/')) {
    return reply(200, { id: 'I-MEMBER000001', plan_id: 'P-GOLD', status: subscriptionStatus, custom_id: 'uid-member', billing_info: {} });
  }
  return reply(404, { message: 'not found' });
};

const inTenDays = new Date(Date.now() + 10 * 86400000).toISOString();
const fake = createFakeFirestore({
  memberships: [{
    id: 'uid-member', uid: 'uid-member', source: 'paypal', status: 'ACTIVE', planId: 'P-GOLD',
    subscriptionId: 'I-MEMBER000001', nextBillingTime: inTenDays, paidThrough: inTenDays, syncedAtMs: Date.now()
  }],
  users: []
});

mock.module('../api/_lib/firebase-admin.js', mockFirebaseAdmin(fake, {
  adminAuth: { async verifyIdToken(token) { return { uid: token, email: `${token}@example.com` }; } }
}));
mock.module('../lib/features.js', { namedExports: { MEMBERSHIPS_OPEN: false } });

const { default: create } = await import('../api/subscription/create.js');
const { default: upgrade } = await import('../api/subscription/upgrade.js');
const { default: status } = await import('../api/subscription/status.js');
const { default: cancel } = await import('../api/subscription/cancel.js');
const { renderPartials, renderConditions } = await import('../vite-partials.js');

async function call(handler, uid, method, body = {}) {
  const { req, res } = createFakeReqRes({ method, body, headers: { authorization: `Bearer ${uid}` } });
  await handler(req, res);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

test('paused: subscribing and upgrading are refused before reaching PayPal', async () => {
  const signUp = await call(create, 'uid-new', 'POST', { planId: 'P-GOLD' });
  const better = await call(upgrade, 'uid-member', 'POST', { planId: 'P-ZAFIRO' });
  for (const result of [signUp, better]) {
    assert.equal(result.status, 403);
    assert.match(result.body.error, /no estamos ofreciendo membresías/);
  }
  assert.equal(paypalCalls.length, 0);
});

test('paused: a current member stays active and can still cancel in PayPal', async () => {
  assert.equal((await call(status, 'uid-member', 'GET')).body.active, true);

  const result = await call(cancel, 'uid-member', 'POST');
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.ok(paypalCalls.includes('/v1/billing/subscriptions/I-MEMBER000001/cancel'));
});

const PAGES = ['index', 'contacto', 'standings', 'reservas', 'suscripcion'];
const page = (name, features) => renderConditions(
  renderPartials(fs.readFileSync(new URL(`../${name}.html`, import.meta.url), 'utf8'), new URL('../partials', import.meta.url).pathname),
  features
);

test('paused: no page links to /suscripcion, and no marker is left in the HTML', () => {
  for (const name of PAGES) {
    const html = page(name, { memberships: false });
    assert.doesNotMatch(html, /href="\/suscripcion"/, name);
    assert.doesNotMatch(html, /@if|@endif/, name);
    assert.doesNotMatch(html, /con membresía\)/, name);
  }
  assert.match(page('suscripcion', { memberships: false }), /noindex/);
});

test('open: the links, the plans and the indexing come back', () => {
  for (const name of PAGES) {
    const html = page(name, { memberships: true });
    assert.equal(html.match(/href="\/suscripcion"/g).length, 3, name);
    assert.doesNotMatch(html, /@if|@endif/, name);
    JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  }
  const plans = page('suscripcion', { memberships: true });
  assert.match(plans, /id="subTiers"/);
  assert.doesNotMatch(plans, /noindex/);
});
