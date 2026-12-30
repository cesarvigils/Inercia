// One check per small bug: the month and year the standings and events show,
// name matching, the payment method in MIS RESERVAS, proof cleanup and the
// start times of a change request.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createFakeFirestore, mockFirebaseAdmin } from './helpers/fake-firestore.mjs';

const PROOF = 'reservation-proofs/a/old.png';
const DONE = 'reservation-proofs/a/done.png';
const deletedFiles = [];
const file = (name) => ({
  name,
  metadata: { timeCreated: '2020-01-01T00:00:00Z', size: 1 },
  delete: async () => deletedFiles.push(name)
});

const fake = createFakeFirestore({
  reservations: [
    { id: 'waiting', status: 'pending', paymentProof: { path: PROOF } },
    { id: 'done', status: 'approved', paymentProof: { path: DONE } }
  ]
});
// What proof-cleanup.js also uses: select/get on snapshots and batches.
const withRefs = (query) => new Proxy(query, {
  get: (target, key) => {
    if (key === 'where' || key === 'select') return (...args) => withRefs(target[key](...args));
    if (key !== 'get') return target[key];
    return async () => {
      const { docs } = await target.get();
      return {
        empty: !docs.length,
        size: docs.length,
        docs: docs.map((doc) => ({
          ...doc,
          ref: fake.doc(`reservations/${doc.id}`),
          get: (path) => path.split('.').reduce((value, name) => value?.[name], doc.data())
        }))
      };
    };
  }
});
const db = {
  ...fake,
  collection: (name) => withRefs(fake.collection(name)),
  batch: () => {
    const writes = [];
    return { update: (ref, data) => writes.push([ref, data]), commit: () => Promise.all(writes.map(([ref, data]) => ref.update(data))) };
  }
};

mock.module('../api/_lib/firebase-admin.js', mockFirebaseAdmin(db, {
  adminStorage: { bucket: () => ({ getFiles: async () => [[file(PROOF), file(DONE)], null] }) }
}));
mock.module('../js/profile/api.js', {
  namedExports: {
    postJson: async () => ({}),
    getJson: async () => ({
      reservations: [
        { id: '1', date: '2099-01-01', time: '15:00', status: 'pending', payment: 'transferencia', pricing: { total: 200 } },
        { id: '2', date: '2099-01-02', time: '15:00', status: 'approved', payment: { method: 'paypal' }, pricing: { total: 200 } },
        // Never paid: none of these is a booking, even inside the 15 minutes.
        ...['payment_pending', 'payment_failed', 'cancelled', 'expired'].map((status) => (
          { id: status, date: '2099-01-03', time: '15:00', status, paymentPendingExpiresAt: { _seconds: Date.now() / 1000 + 600 }, payment: { method: 'paypal', paidAt: null } }
        )),
        { id: 'stuck', date: '2099-01-03', time: '15:00', status: 'payment_pending', payment: { method: 'paypal', paidAt: null, capturingAtMs: Date.now() - 180_000 } },
        { id: 'charging', date: '2099-01-04', time: '15:00', status: 'payment_pending', payment: { method: 'paypal', paidAt: null, capturingAtMs: Date.now() } },
        { id: 'refunded', date: '2099-01-05', time: '15:00', status: 'cancelled', payment: { method: 'paypal', paidAt: { _seconds: 1 } } }
      ]
    })
  }
});

const { parseSheetDate } = await import('../api/_lib/events.js');
const { latestTab, describeTab } = await import('../api/standings.js');
const { normalizeDriverName } = await import('../lib/driver-name.js');
const { loadReservations } = await import('../js/profile/reservations.js');
const { cleanupProofs } = await import('../api/_lib/proof-cleanup.js');
const { validateChangeRequest } = await import('../api/_lib/change-requests.js');

test('events: a date without a year lands on the nearest one', () => {
  assert.equal(parseSheetDate('12/28', '2027-01-03'), '2026-12-28');
  assert.equal(parseSheetDate('1/5', '2026-12-22'), '2027-01-05');
  assert.equal(parseSheetDate('6/10', '2027-01-03'), '2027-06-10');
});

test('standings: Honduras month, and the latest tab when this month has none', () => {
  const titles = ['10. Octubre Mexico', '11. Noviembre Interlagos', '12. Diciembre 2025 Imola'];
  // 30 November, 20:00 in Honduras, is already December in UTC.
  assert.equal(latestTab(titles, new Date('2026-12-01T02:00:00Z')).circuito, 'Interlagos');
  assert.equal(latestTab(titles, new Date('2026-12-15T18:00:00Z')).circuito, 'Interlagos');
  assert.equal(latestTab([...titles, '12. Diciembre Abu Dhabi'], new Date('2026-12-15T18:00:00Z')).circuito, 'Abu Dhabi');
  assert.equal(describeTab('12. Diciembre X', new Date('2027-01-01T03:00:00Z')).year, 2026);
  assert.equal(latestTab(['Eventos'], new Date()), null);
});

test('driver names match without accents, case or the sheet tags', () => {
  for (const name of ['César Vigil (S)', 'CESAR  VIGIL (T)', 'cesar vigil (S) (T)', ' Cesar Vigil ']) {
    assert.equal(normalizeDriverName(name), 'cesar vigil');
  }
  assert.notEqual(normalizeDriverName('Cesar Vigil Jr'), 'cesar vigil');
});

test('MIS RESERVAS: a transfer shows as being verified, an unpaid PayPal checkout not at all', async () => {
  const { upcoming, past } = await loadReservations({});
  assert.deepEqual(upcoming.map((item) => [item.paymentMethod, item.status.label]), [
    ['transferencia', 'VERIFICANDO PAGO'],
    ['paypal', 'CONFIRMADA'],
    ['paypal', 'CONFIRMANDO PAGO']
  ]);
  assert.deepEqual(past.map((item) => item.id), ['refunded']);
});

test('proof cleanup keeps the proof of a booking still waiting', async () => {
  process.env.FIREBASE_STORAGE_BUCKET = 'bucket';
  const summary = await cleanupProofs();
  assert.deepEqual(deletedFiles, [DONE]);
  assert.equal(summary.skippedPending, 1);
  assert.equal(summary.marked, 1);
  assert.ok(fake.read('reservations', 'done').paymentProof.deletedAt);
  assert.equal(fake.read('reservations', 'done').paymentProof.path, DONE);
});

test('change request: only real dates and times on the grid', () => {
  const reservation = { uid: 'a', status: 'approved', date: '2026-12-23', time: '15:00', duration: 1 };
  const config = { slotMinutes: 30, bookingWindowDays: 60, closedDates: ['2026-12-24'], hours: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((day) => [day, ['13:00', '21:00']])) };
  const ask = (date, time) => validateChangeRequest({ type: 'reschedule', date, time }, reservation, {
    uid: 'a', now: { date: '2026-12-22', minutes: 600 }, config
  });
  assert.deepEqual(ask('2026-12-26', '16:00').requested, { date: '2026-12-26', time: '16:00' });
  assert.throws(() => ask('2026-12-26', '16:10'), /horas de inicio/);
  assert.throws(() => ask('2026-12-24', '16:00'), /cerrados/);
  assert.throws(() => ask('2026-12-32', '16:00'), /fecha/);
});

test('every page Vite builds has its address in vercel.json', () => {
  const config = fs.readFileSync(new URL('../vite.config.js', import.meta.url), 'utf8');
  const served = JSON.parse(fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')).rewrites.map((rule) => rule.destination);
  const pages = [...config.matchAll(/root\('([a-z0-9]+\.html)'\)/g)].map((match) => match[1]).filter((page) => page !== '404.html');
  assert.ok(pages.includes('reserva.html'));
  for (const page of pages) assert.ok(served.includes(`/${page}`), page);
});
