// A PayPal payment always ends as a booking or as a refund, and never on a
// slot someone else holds: late captures, cancelling mid-capture, a slow
// webhook. Also the limits on what one account can hold.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeFirestore, createFakeReqRes, mockFirebaseAdmin } from './helpers/fake-firestore.mjs';

process.env.PAYPAL_CLIENT_ID = 'client';
process.env.PAYPAL_CLIENT_SECRET = 'secret';
process.env.PAYPAL_WEBHOOK_ID = 'hook';
process.env.PAYPAL_HNL_USD_RATE = '26';

// Tuesday 09:00 in Honduras.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-22T15:00:00Z') });

const DAY = '2026-12-23';
const amounts = {};
const captured = [];
const refunds = [];
let onCapture = null;
let insideCapture = false;
let refundWorks = true;
let captureStatus = 'COMPLETED';

const captureOf = (order) => ({ id: `CAP-${order}`, status: captureStatus, amount: { currency_code: 'USD', value: amounts[order] } });

globalThis.fetch = async (url, options = {}) => {
  const { pathname } = new URL(url);
  const reply = (status, data) => ({ ok: status < 300, status, json: async () => data, text: async () => JSON.stringify(data) });
  if (pathname.endsWith('/oauth2/token')) return reply(200, { access_token: 't', expires_in: 3600 });
  if (pathname.endsWith('/verify-webhook-signature')) return reply(200, { verification_status: 'SUCCESS' });
  if (pathname === '/v2/checkout/orders') {
    const id = `O${Object.keys(amounts).length + 1}`;
    amounts[id] = JSON.parse(options.body).purchase_units[0].amount.value;
    return reply(201, { id, status: 'CREATED' });
  }
  const order = pathname.match(/orders\/(\w+)\/capture$/)?.[1];
  if (order) {
    captured.push(order);
    insideCapture = true;
    await onCapture?.(order);
    insideCapture = false;
    return reply(201, { id: order, status: 'COMPLETED', purchase_units: [{ payments: { captures: [captureOf(order)] } }] });
  }
  const refunded = pathname.match(/captures\/([\w-]+)\/refund$/)?.[1];
  if (refunded) {
    refunds.push({ capture: refunded, requestId: options.headers['PayPal-Request-Id'] });
    if (!refundWorks) return reply(500, { message: 'down' });
    return reply(201, { id: `REF-${refunded}`, status: 'COMPLETED', amount: { value: amounts[refunded.slice(4)], currency_code: 'USD' } });
  }
  throw new Error(`Unexpected call ${pathname}`);
};

const fake = createFakeFirestore({
  users: ['a', 'b', 'c'].map((id) => ({ id, name: `Cliente Prueba ${id}`, email: `${id}@example.com`, phone: '+50499998888' })),
  rigs: ['s1', 's2'].map((id, order) => ({ id, name: id, type: 'standard', status: 'active', order })),
  settings: [{ id: 'reservations', paypal: { enabled: true, hnlPerUsd: 26 } }],
  promotions: [], memberships: [], reservations: [], reservationLocks: [], paypalFailures: [], availabilityLockdowns: []
});

mock.module('../api/_lib/firebase-admin.js', mockFirebaseAdmin(fake, {
  adminAuth: { async verifyIdToken(token) { return { uid: token, email: `${token}@example.com` }; } },
  adminStorage: {
    bucket: () => ({
      file: (name) => ({ name, exists: async () => [true], getMetadata: async () => [{ size: 1000, contentType: 'image/png' }] })
    })
  }
}));

const { __clearCacheForTests } = await import('../api/_lib/reservations.js');
const load = async (path) => (await import(`../api/${path}`)).default;
const create = await load('reservations/create.js');
const createOrder = await load('paypal/create-order.js');
const capture = await load('paypal/capture-order.js');
const cancel = await load('paypal/cancel-order.js');
const webhook = await load('paypal/webhook.js');
const calendar = await load('reservations/calendar.js');

const signature = Object.fromEntries(['transmission-id', 'transmission-time', 'transmission-sig', 'cert-url', 'auth-algo']
  .map((name) => [`paypal-${name}`, 'x']));

async function call(handler, uid, body) {
  __clearCacheForTests();
  if (!insideCapture) mock.timers.tick(61_000); // past the per-minute rate limits
  const { req, res } = createFakeReqRes({ method: 'POST', body, headers: uid ? { authorization: `Bearer ${uid}` } : signature });
  await handler(req, res);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

let proofs = 0;
const slot = (extra) => ({ date: DAY, time: '15:00', duration: 1, rigIds: ['s1'], ...extra });
const transfer = (uid, extra) => call(create, uid, {
  ...slot(extra), payment: 'transferencia', proofPath: extra?.proofPath || `reservation-proofs/${uid}/${proofs += 1}.png`
});
const checkout = async (uid, extra) => {
  const result = await call(createOrder, uid, slot(extra));
  assert.equal(result.status, 201, JSON.stringify(result.body));
  return { reservationId: result.body.reservationId, orderID: result.body.orderID };
};
const completed = (order) => call(webhook, null, {
  event_type: 'PAYMENT.CAPTURE.COMPLETED',
  resource: { ...captureOf(order), supplementary_data: { related_ids: { order_id: order } } }
});
const read = (id) => fake.read('reservations', id);
const locksOf = (id) => fake.list('reservationLocks').filter((lock) => lock.reservationId === id).length;
const reset = () => {
  for (const name of ['reservations', 'reservationLocks', 'paypalFailures']) fake.setDocs(name, []);
  captured.length = 0;
  refunds.length = 0;
  onCapture = null;
  refundWorks = true;
  captureStatus = 'COMPLETED';
};

test('late payment, slot taken meanwhile: nothing is charged and the other booking stands', async () => {
  reset();
  const order = await checkout('a');
  mock.timers.tick(16 * 60_000);
  assert.equal((await transfer('b')).status, 201);

  const result = await call(capture, 'a', order);
  assert.equal(result.status, 409);
  assert.match(result.body.error, /No se te cobró/);
  assert.deepEqual(captured, []);
  assert.equal(read(order.reservationId).status, 'cancelled');
  assert.equal(fake.list('reservationLocks').every((lock) => lock.uid === 'b'), true);
});

test('late payment, slot still free: it is booked', async () => {
  reset();
  const order = await checkout('a');
  mock.timers.tick(16 * 60_000);
  assert.equal((await call(capture, 'a', order)).status, 200);
  assert.equal(read(order.reservationId).status, 'approved');
  assert.equal(locksOf(order.reservationId), 2);
  assert.equal((await transfer('b')).status, 409);
});

test('cancelling (or starting over) while PayPal takes the money does not lose the booking', async () => {
  reset();
  const order = await checkout('a');
  const during = [];
  onCapture = async () => {
    onCapture = null;
    during.push((await call(cancel, 'a', order)).status, (await transfer('a')).status);
  };
  assert.equal((await call(capture, 'a', order)).status, 200);
  assert.deepEqual(during, [409, 409]);
  assert.equal(read(order.reservationId).status, 'approved');

  // Nor can a paid booking be cancelled from the checkout.
  assert.equal((await call(cancel, 'a', order)).status, 409);
  assert.equal(read(order.reservationId).status, 'approved');
  assert.equal(locksOf(order.reservationId), 2);
});

test('PayPal did not take the money: the checkout can be retried or cancelled', async () => {
  reset();
  const order = await checkout('a');
  captureStatus = 'PENDING';
  assert.equal((await call(capture, 'a', order)).status, 409);
  assert.equal(read(order.reservationId).status, 'payment_pending');
  assert.equal((await call(cancel, 'a', order)).status, 200);
  assert.equal(read(order.reservationId).status, 'cancelled');
  assert.equal(locksOf(order.reservationId), 0);
});

test('webhook: a payment for a cancelled booking is booked if the slot is free', async () => {
  reset();
  const order = await checkout('a');
  await call(cancel, 'a', order);
  await completed(order.orderID);
  assert.equal(read(order.reservationId).status, 'approved');
  assert.equal(locksOf(order.reservationId), 2);
  assert.deepEqual(refunds, []);
});

test('webhook: if the slot is gone the payment is returned, once', async () => {
  reset();
  const order = await checkout('a');
  await call(cancel, 'a', order);
  await transfer('b');
  await completed(order.orderID);
  await completed(order.orderID);

  const saved = read(order.reservationId);
  assert.equal(saved.status, 'cancelled');
  assert.equal(saved.payment.status, 'refunded');
  assert.equal(saved.payment.refundedHNL, saved.pricing.total);
  assert.deepEqual(refunds, [{ capture: `CAP-${order.orderID}`, requestId: `auto-refund-CAP-${order.orderID}` }]);
  assert.equal(fake.list('paypalFailures')[0].stage, 'auto-refund');
});

test('webhook: a refund PayPal refused is recorded and retried with the same id', async () => {
  reset();
  const order = await checkout('a');
  await call(cancel, 'a', order);
  await transfer('b');
  refundWorks = false;
  assert.equal((await completed(order.orderID)).status, 500, 'PayPal will send it again');
  assert.equal(read(order.reservationId).payment.status, 'paid', 'stays refundable in the panel');
  assert.equal(fake.list('paypalFailures')[0].stage, 'auto-refund-failed');

  refundWorks = true;
  await completed(order.orderID);
  assert.equal(read(order.reservationId).payment.status, 'refunded');
  assert.equal(new Set(refunds.map((item) => item.requestId)).size, 1);
});

test('webhook: a repeated event does not refund a paid booking that staff cancelled', async () => {
  reset();
  const order = await checkout('a');
  await call(capture, 'a', order);
  await fake.doc(`reservations/${order.reservationId}`).update({ status: 'cancelled' });
  await completed(order.orderID);
  assert.equal(read(order.reservationId).status, 'cancelled');
  assert.deepEqual(refunds, []);
});

test('create-order: calls without a session write nothing', async () => {
  reset();
  assert.equal((await call(createOrder, null, {})).status, 401);
  assert.equal(fake.list('paypalFailures').length, 0);
});

test('start times must be on the grid and dates must exist', async () => {
  reset();
  for (const extra of [{ time: '15:17' }, { time: '15:75' }, { date: '2026-12-32' }]) {
    assert.equal((await transfer('a', extra)).status, 400, JSON.stringify(extra));
  }
});

test('24 December is closed for transfers and PayPal; 25 and 31 are open', async () => {
  reset();
  assert.equal((await transfer('a', { date: '2026-12-24' })).status, 400);
  assert.equal((await call(createOrder, 'a', slot({ date: '2026-12-24' }))).status, 400);
  for (const date of ['2026-12-25', '2026-12-31']) assert.equal((await transfer('a', { date })).status, 201, date);

  const { req, res } = createFakeReqRes({ method: 'GET', query: {} });
  await calendar(req, res);
  const { days } = JSON.parse(res.body);
  assert.deepEqual(days.filter((day) => day.status === 'closed').map((day) => day.date), ['2026-12-24', '2026-12-28']);
});

test('one proof pays one booking, and one account holds at most 5 unconfirmed', async () => {
  reset();
  const proofPath = 'reservation-proofs/c/same.png';
  assert.equal((await transfer('c', { proofPath })).status, 201);
  const reused = await transfer('c', { time: '16:00', proofPath });
  assert.equal(reused.status, 409);
  assert.match(reused.body.error, /comprobante/);

  for (const time of ['16:00', '17:00', '18:00', '19:00']) {
    assert.equal((await transfer('c', { time })).status, 201, time);
  }
  const sixth = await transfer('c', { rigIds: ['s2'] });
  assert.equal(sixth.status, 409);
  assert.match(sixth.body.error, /5 reservas/);

  // Once the team approves one there is room again; others are not affected.
  await fake.doc(`reservations/${fake.list('reservations')[0].id}`).update({ status: 'approved' });
  assert.equal((await transfer('c', { rigIds: ['s2'] })).status, 201);
});

test('a free booking (100% code) is confirmed as EFECTIVO; paying cash is still for members', async () => {
  reset();
  fake.setDocs('promotions', [{ id: 'p', name: 'Gratis', active: true, kind: 'percent', value: 100, code: 'GRATIS' }]);
  const free = await call(create, 'b', { ...slot(), payment: 'efectivo', promoCode: 'GRATIS' });
  assert.equal(free.status, 201, JSON.stringify(free.body));
  assert.equal(fake.list('reservations')[0].pricing.total, 0);

  const paypal = await call(createOrder, 'b', { ...slot({ time: '17:00' }), promoCode: 'GRATIS' });
  assert.equal(paypal.status, 400);
  assert.match(paypal.body.error, /EFECTIVO/);

  const cash = await call(create, 'b', { ...slot({ time: '17:00' }), payment: 'efectivo' });
  assert.equal(cash.status, 403);
  fake.setDocs('promotions', []);
});
