// Change / cancel requests from MIS RESERVAS (api/_lib/change-requests.js and
// POST /api/reservations/change-request). The request never changes the
// booking itself: it only waits for an admin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createFakeFirestore, createFakeReqRes, mockFirebaseAdmin } from './helpers/fake-firestore.mjs';

function hondurasToday(offset = 0) {
  const now = new Date(Date.now() - 6 * 3600e3 + offset * 864e5);
  return now.toISOString().slice(0, 10);
}
const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
// A date 2..6 days out that is open (not Monday) under the default hours.
function openDay(skip = 0) {
  let found = 0;
  for (let i = 2; i < 9; i += 1) {
    const date = hondurasToday(i);
    if (weekday(date) !== 1 && found++ === skip) return date;
  }
  throw new Error('no open day');
}

const DAY = openDay(0);
const OTHER = openDay(1);

const fake = createFakeFirestore({
  reservations: [
    { id: 'r1', uid: 'uid-ana', code: 'IN-1', status: 'approved', date: DAY, time: '16:00', duration: 2, rigs: [{ id: 'rig-1', type: 'standard' }], customer: { name: 'Ana', phoneNumber: '99998888' } },
    { id: 'r2', uid: 'uid-ana', code: 'IN-2', status: 'rejected', date: DAY, time: '16:00', duration: 1 },
    { id: 'r3', uid: 'uid-ana', code: 'IN-3', status: 'approved', date: hondurasToday(-2), time: '16:00', duration: 1 },
    { id: 'r4', uid: 'uid-luis', code: 'IN-4', status: 'pending', date: DAY, time: '18:00', duration: 1 },
    { id: 'r5', uid: 'uid-ana', code: 'IN-5', status: 'approved', date: DAY, time: '16:00', duration: 1, rigs: [{ id: 'rig-1', type: 'standard' }], customer: {} },
    { id: 'r6', uid: 'uid-eva', code: 'IN-6', status: 'approved', date: DAY, time: '20:00', duration: 1, rigs: [{ id: 'rig-1', type: 'standard' }], customer: {} }
  ],
  rigs: [
    { id: 'rig-1', type: 'standard', status: 'active' },
    { id: 'rig-2', type: 'premium', status: 'active' }
  ],
  availabilityLockdowns: [{ id: 'l1', date: OTHER, start: '20:00', end: '21:00', active: true }],
  reservationLocks: [
    // r1/r5's own time, and someone else's session the other day.
    ...['1600', '1630', '1700', '1730'].map((slot) => ({ id: `${DAY}_${slot}_rig-1`, reservationId: slot < '1700' ? 'r5' : 'r1' })),
    ...['1400', '1430'].map((slot) => ({ id: `${OTHER}_${slot}_rig-1`, reservationId: 'r4' }))
  ],
  settings: []
});

mock.module('../api/_lib/firebase-admin.js', mockFirebaseAdmin(fake, {
  adminAuth: {
    async verifyIdToken(token) {
      if (!token.startsWith('uid-')) throw new Error('bad token');
      return { uid: token, email: `${token}@example.com` };
    }
  }
}));

const { default: handler } = await import('../api/reservations/change-request.js');
const { validateChangeRequest } = await import('../api/_lib/change-requests.js');

async function post(uid, body) {
  const { req, res } = createFakeReqRes({
    method: 'POST',
    body,
    headers: uid ? { authorization: `Bearer ${uid}` } : {}
  });
  await handler(req, res);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

async function get(uid, reservationId) {
  const { req, res } = createFakeReqRes({ method: 'GET', query: { reservationId }, headers: { authorization: `Bearer ${uid}` } });
  await handler(req, res);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

test('needs a session', async () => {
  const result = await post(null, { reservationId: 'r1', type: 'cancel' });
  assert.equal(result.status, 401);
});

test('someone else\'s booking reads as not found', async () => {
  const result = await post('uid-ana', { reservationId: 'r4', type: 'cancel' });
  assert.equal(result.status, 404);
});

test('rejected or past bookings cannot be changed', async () => {
  assert.equal((await post('uid-ana', { reservationId: 'r2', type: 'cancel' })).status, 409);
  assert.equal((await post('uid-ana', { reservationId: 'r3', type: 'cancel' })).status, 409);
});

test('reschedule must fit the opening hours and be a real change', async () => {
  const config = { bookingWindowDays: 10, hours: { 0: ['12:00', '21:00'], 2: ['14:00', '21:00'], 3: ['14:00', '21:00'], 4: ['14:00', '21:00'], 5: ['14:00', '21:00'], 6: ['12:00', '21:00'] } };
  const now = { date: hondurasToday(), minutes: 10 * 60 };
  const reservation = { uid: 'u', status: 'approved', date: DAY, time: '16:00', duration: 2 };
  const check = (body) => validateChangeRequest(body, reservation, { uid: 'u', now, config });

  assert.throws(() => check({ type: 'reschedule', date: OTHER, time: '20:00' }), /abrimos/, 'ends after closing');
  assert.throws(() => check({ type: 'reschedule', date: OTHER, time: '09:00' }), /abrimos/);
  assert.throws(() => check({ type: 'reschedule', date: DAY, time: '16:00' }), /misma/);
  assert.throws(() => check({ type: 'reschedule', date: hondurasToday(30), time: '16:00' }), /fuera/);
  // Same window as the booking page: today + 9 days is the last one.
  assert.throws(() => check({ type: 'reschedule', date: hondurasToday(10), time: '16:00' }), /fuera/);
  assert.throws(() => check({ type: 'reschedule', date: OTHER, time: '20:00' }), /2:00 p\. m\. a 9:00 p\. m\./);
  assert.throws(() => check({ type: 'reschedule', date: OTHER }), /fecha y la hora/);
  assert.throws(() => check({ type: 'swap' }), /Elegí/);

  const monday = [...Array(9).keys()].map((i) => hondurasToday(i + 1)).find((date) => weekday(date) === 1);
  assert.throws(() => check({ type: 'reschedule', date: monday, time: '16:00' }), /cerrados/);

  assert.deepEqual(check({ type: 'reschedule', date: OTHER, time: '19:00', note: '  porfa  ' }), {
    type: 'reschedule',
    requested: { date: OTHER, time: '19:00' },
    note: 'porfa'
  });
});

test('a valid request is stored as pending and the booking itself does not move', async () => {
  const result = await post('uid-ana', { reservationId: 'r1', type: 'reschedule', date: OTHER, time: '17:00', note: 'Me salió un viaje' });
  assert.equal(result.status, 201);
  assert.equal(result.body.request.status, 'pending');

  const stored = fake.read('changeRequests', result.body.request.id);
  assert.equal(stored.uid, 'uid-ana');
  assert.equal(stored.type, 'reschedule');
  assert.deepEqual(stored.requested, { date: OTHER, time: '17:00' });
  assert.deepEqual(stored.current, { date: DAY, time: '16:00', duration: 2 });
  assert.equal(stored.customer.phoneNumber, '99998888');

  const reservation = fake.read('reservations', 'r1');
  assert.equal(reservation.date, DAY, 'not moved until an admin approves');
  assert.equal(reservation.status, 'approved');
  assert.equal(reservation.changeRequest.status, 'pending');
});

test('only one open request per booking', async () => {
  const result = await post('uid-ana', { reservationId: 'r1', type: 'cancel' });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /revisión/);
});

test('the form only offers free times', async () => {
  const { status, body } = await get('uid-ana', 'r5');
  assert.equal(status, 200);
  assert.equal(body.days.length, 10);

  const other = body.days.find((day) => day.date === OTHER);
  assert.ok(!other.times.includes('14:00'), 'its simulator type is taken then, even if a Premium is free');
  assert.ok(!other.times.includes('20:00'), 'blocked in the panel');
  assert.ok(other.times.includes('15:00'));

  const same = body.days.find((day) => day.date === DAY);
  assert.ok(!same.times.includes('16:00'), 'the time it already has is not a change');

  const monday = body.days.find((day) => weekday(day.date) === 1);
  assert.deepEqual([monday.closed, monday.times], [true, []]);
});

test('a longer booking can move into its own hours', async () => {
  const { body } = await get('uid-ana', 'r1');
  const same = body.days.find((day) => day.date === DAY);
  assert.ok(same.times.includes('17:00'), 'its own 17:00 hour does not block it');
});

test('someone else\'s booking has no options', async () => {
  assert.equal((await get('uid-ana', 'r4')).status, 404);
});

test('a time taken in the meantime is refused and nothing is stored', async () => {
  const result = await post('uid-eva', { reservationId: 'r6', type: 'reschedule', date: OTHER, time: '14:00' });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /ya no está libre/);
  assert.equal(fake.read('reservations', 'r6').changeRequest, undefined);
});
