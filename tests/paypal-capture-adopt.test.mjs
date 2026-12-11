// capture-order.js: the PayPal button made a second order while the first
// window was still open, the second order's reservation replaced the first,
// and the customer approved the FIRST order. That used to fail with "La
// orden de PayPal no corresponde a esta reserva" (2026-12-11). Now the
// first order pays for the current reservation when it is the same booking.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createFakeFirestore, createFakeReqRes, mockFirebaseAdmin } from './helpers/fake-firestore.mjs';

process.env.PAYPAL_CLIENT_ID = 'client';
process.env.PAYPAL_CLIENT_SECRET = 'secret';

const captures = [];

globalThis.fetch = async (url, options = {}) => {
  const { pathname } = new URL(url);
  const reply = (status, body) => ({ ok: status < 300, status, async json() { return body; } });
  if (pathname === '/v1/oauth2/token') return reply(200, { access_token: 'token' });
  const capture = pathname.match(/^\/v2\/checkout\/orders\/([^/]+)\/capture$/);
  if (capture) {
    captures.push({ order: capture[1], requestId: options.headers?.['PayPal-Request-Id'] });
    return reply(201, {
      id: capture[1],
      status: 'COMPLETED',
      purchase_units: [{ payments: { captures: [{ id: `CAP-${capture[1]}`, status: 'COMPLETED', amount: { currency_code: 'USD', value: '7.51' } }] } }]
    });
  }
  throw new Error(`Unexpected PayPal call ${pathname}`);
};

const booking = { date: '2026-12-11', time: '16:00', duration: 1, rigIds: ['s01'] };
const fake = createFakeFirestore({
  reservations: [
    { id: 'old', uid: 'uid-a', status: 'cancelled', ...booking, payment: { method: 'paypal', status: 'cancelled', paypalOrderId: 'ORDER-OLD', amountUSD: '7.51' } },
    { id: 'new', uid: 'uid-a', status: 'payment_pending', ...booking, payment: { method: 'paypal', status: 'pending', paypalOrderId: 'ORDER-NEW', amountUSD: '7.51' } },
    { id: 'other', uid: 'uid-b', status: 'cancelled', ...booking, payment: { method: 'paypal', status: 'cancelled', paypalOrderId: 'ORDER-B', amountUSD: '7.51' } },
    { id: 'diff', uid: 'uid-a', status: 'cancelled', ...booking, time: '18:00', payment: { method: 'paypal', status: 'cancelled', paypalOrderId: 'ORDER-DIFF', amountUSD: '7.51' } },
    { id: 'new2', uid: 'uid-c', status: 'payment_pending', ...booking, payment: { method: 'paypal', status: 'pending', paypalOrderId: 'ORDER-C', amountUSD: '7.51' } }
  ]
});

mock.module('../api/_lib/firebase-admin.js', mockFirebaseAdmin(fake, {
  adminAuth: { async verifyIdToken(token) { return { uid: token, email: `${token}@example.com` }; } }
}));

const { default: capture } = await import('../api/paypal/capture-order.js');

const read = async (id) => (await fake.doc(`reservations/${id}`).get()).data();

async function call(uid, body) {
  const { req, res } = createFakeReqRes({ method: 'POST', body, headers: { authorization: `Bearer ${uid}` } });
  await capture(req, res);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

test('capture: an order for another booking or another customer is still refused', async () => {
  const otherCustomer = await call('uid-a', { reservationId: 'new', orderID: 'ORDER-B' });
  assert.equal(otherCustomer.status, 409);
  assert.match(otherCustomer.body.error, /no corresponde/);
  const otherTime = await call('uid-a', { reservationId: 'new', orderID: 'ORDER-DIFF' });
  assert.equal(otherTime.status, 409);
  const unknown = await call('uid-a', { reservationId: 'new', orderID: 'ORDER-NOPE' });
  assert.equal(unknown.status, 409);
  assert.equal(captures.length, 0, 'nothing is captured when the order does not match');
});

test('capture: the earlier order of the same booking pays the current reservation', async () => {
  const result = await call('uid-a', { reservationId: 'new', orderID: 'ORDER-OLD' });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.status, 'approved');
  const saved = await read('new');
  assert.equal(saved.status, 'approved');
  // The fake stores dotted update paths as literal keys.
  assert.equal(saved['payment.status'], 'paid');
  assert.equal(saved['payment.paypalOrderId'], 'ORDER-OLD');
  assert.equal(saved['payment.paypalCaptureId'], 'CAP-ORDER-OLD');
  assert.equal(saved['payment.adoptedFromEarlierOrder'], true);
  assert.deepEqual(captures.at(-1), { order: 'ORDER-OLD', requestId: 'capture-new-ORDER-OLD' });
});

test('capture: the normal case (matching order) is unchanged', async () => {
  const result = await call('uid-c', { reservationId: 'new2', orderID: 'ORDER-C' });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal((await read('new2'))['payment.adoptedFromEarlierOrder'], undefined);
});
