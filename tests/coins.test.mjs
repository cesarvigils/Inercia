// INERCIA COINS: the pure earn rules (lib/coins.js) and the award / reversal
// process against the in-memory Firestore (api/_lib/coins.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createFakeFirestore, createFakeReqRes, mockFirebaseAdmin } from './helpers/fake-firestore.mjs';
import {
  bookingTier,
  coinMultiplier,
  coinsForReservation,
  normalizeCoinSettings,
  reservationEnded
} from '../lib/coins.js';

// 2026-12-06 18:00 in Honduras (UTC-6).
const NOW = new Date('2026-12-07T00:00:00Z');

const fake = createFakeFirestore({
  reservations: [
    { id: 'done', uid: 'u1', code: 'IN-1', status: 'approved', date: '2026-12-05', time: '15:00', duration: 2, pricing: { total: 400 } },
    { id: 'gold', uid: 'u1', code: 'IN-2', status: 'approved', date: '2026-12-06', time: '14:00', duration: 1, pricing: { total: 180 }, membershipTierAtBooking: 'Gold' },
    { id: 'later', uid: 'u1', code: 'IN-3', status: 'approved', date: '2026-12-06', time: '17:00', duration: 2, pricing: { total: 400 } },
    { id: 'pending', uid: 'u1', code: 'IN-4', status: 'pending', date: '2026-12-04', time: '14:00', duration: 1, pricing: { total: 200 } },
    { id: 'free', uid: 'u2', code: 'IN-5', status: 'approved', date: '2026-12-05', time: '14:00', duration: 1, pricing: { total: 0, membershipTier: 'Zafiro' } },
    { id: 'old', uid: 'u2', code: 'IN-6', status: 'approved', date: '2026-11-01', time: '14:00', duration: 1, pricing: { total: 900 } },
    { id: 'future', uid: 'u2', code: 'IN-7', status: 'approved', date: '2026-12-09', time: '14:00', duration: 1, pricing: { total: 200 } }
  ],
  memberships: [],
  settings: []
});

mock.module('../api/_lib/firebase-admin.js', mockFirebaseAdmin(fake));

const { runCoinAwards, getCoinAccount, reverseReservation } = await import('../api/_lib/coins.js');
const { default: coinsHandler } = await import('../api/coins.js');

test('coinsForReservation: L 10 = 1 coin, rounded down, times the membership multiplier', () => {
  assert.equal(coinsForReservation({ pricing: { total: 400 } }, null), 40);
  assert.equal(coinsForReservation({ pricing: { total: 199 } }, null), 19);
  assert.equal(coinsForReservation({ pricing: { total: 180 } }, 'Gold'), 27, '18 x 1.5');
  assert.equal(coinsForReservation({ pricing: { total: 200 } }, 'Platino'), 35, '20 x 1.75');
  assert.equal(coinsForReservation({ pricing: { total: 200 } }, 'Zafiro'), 40);
  assert.equal(coinsForReservation({ pricing: { total: 0 } }, 'Zafiro'), 0, 'free hours earn nothing');
  assert.equal(coinsForReservation({ pricing: { total: 400 } }, null, { lempirasPerCoin: 20 }), 20);
  assert.equal(coinsForReservation({}, null), 0);
});

test('settings and multipliers fall back to safe defaults', () => {
  assert.deepEqual(normalizeCoinSettings({}), { enabled: false, lempirasPerCoin: 10 }, 'off unless turned on');
  assert.deepEqual(normalizeCoinSettings({ enabled: true }), { enabled: true, lempirasPerCoin: 10 });
  assert.deepEqual(normalizeCoinSettings({ enabled: false, lempirasPerCoin: -3 }), { enabled: false, lempirasPerCoin: 10 });
  assert.equal(coinMultiplier(null), 1);
  assert.equal(coinMultiplier('Nula'), 1);
  assert.equal(coinMultiplier('Zafiro'), 2);
});

test('bookingTier: stored tier wins, then the membership deal, else unknown', () => {
  assert.equal(bookingTier({ membershipTierAtBooking: 'Gold' }), 'Gold');
  assert.equal(bookingTier({ membershipTierAtBooking: null, pricing: { membershipTier: 'Zafiro' } }), null);
  assert.equal(bookingTier({ pricing: { membershipTier: 'Platino' } }), 'Platino');
  assert.equal(bookingTier({ pricing: {} }), undefined);
});

test('reservationEnded uses date + start + duration in Honduras time', () => {
  const now = { date: '2026-12-06', minutes: 18 * 60 };
  assert.equal(reservationEnded({ date: '2026-12-05', time: '20:00', duration: 1 }, now), true);
  assert.equal(reservationEnded({ date: '2026-12-06', time: '16:00', duration: 2 }, now), true);
  assert.equal(reservationEnded({ date: '2026-12-06', time: '17:00', duration: 2 }, now), false);
  assert.equal(reservationEnded({ date: '2026-12-07', time: '12:00', duration: 1 }, now), false);
  assert.equal(reservationEnded({ date: 'nope' }, now), false);
});

test('no settings/coins doc: nothing is credited', async () => {
  fake.setDocs('settings', []);
  const run = await runCoinAwards({ now: NOW });
  assert.equal(run.enabled, false);
  assert.equal(run.checked, 0);
});

test('runCoinAwards credits finished approved bookings once', async () => {
  fake.setDocs('settings', [{ id: 'coins', enabled: true }]);
  const first = await runCoinAwards({ now: NOW });
  assert.equal(first.awarded, 2, 'done + gold');
  assert.equal(first.coins, 40 + 27);
  assert.equal(first.zero, 1, 'the free booking is checked but earns 0');
  assert.equal(fake.read('coinBalances', 'u1').balance, 67);
  assert.equal(fake.read('coinLedger', 'reservation_gold').multiplier, 1.5);
  assert.equal(fake.read('coinLedger', 'reservation_later'), undefined, 'still running');
  assert.equal(fake.read('coinLedger', 'reservation_pending'), undefined, 'not approved');
  assert.equal(fake.read('coinLedger', 'reservation_old'), undefined, 'outside the lookback window');
  assert.equal(fake.read('coinBalances', 'u2'), undefined);

  const second = await runCoinAwards({ now: NOW });
  assert.equal(second.awarded, 0);
  assert.equal(second.already, 3);
  assert.equal(fake.read('coinBalances', 'u1').balance, 67, 'never credited twice');
});

test('a cancelled booking gives its coins back, once', async () => {
  const docs = fake.list('reservations').map((r) => (r.id === 'done' ? { ...r, status: 'cancelled' } : r));
  fake.setDocs('reservations', docs);

  const run = await runCoinAwards({ now: NOW });
  assert.equal(run.reversed, 1);
  const balance = fake.read('coinBalances', 'u1');
  assert.equal(balance.balance, 27);
  assert.equal(balance.earned, 67);
  assert.equal(balance.reversed, 40);
  assert.equal(fake.read('coinLedger', 'reservation_done_reversal').coins, -40);

  const again = await reverseReservation({ id: 'done', status: 'cancelled' });
  assert.equal(again.status, 'already');
  assert.equal(fake.read('coinBalances', 'u1').balance, 27);
});

test('turned off in settings/coins: nothing is credited', async () => {
  fake.setDocs('settings', [{ id: 'coins', enabled: false }]);
  const run = await runCoinAwards({ now: NOW });
  assert.equal(run.enabled, false);
  assert.equal(run.checked, 0);
  fake.setDocs('settings', [{ id: 'coins', enabled: true }]);
});

test('getCoinAccount: balance and newest movements first, no zero entries', async () => {
  const account = await getCoinAccount('u1');
  assert.equal(account.balance, 27);
  assert.deepEqual(account.history.map((entry) => entry.coins).sort((a, b) => a - b), [-40, 27, 40]);
  const empty = await getCoinAccount('nobody');
  assert.deepEqual(empty, { balance: 0, earned: 0, reversed: 0, history: [] });
});

test('GET /api/coins needs a session', async () => {
  const { req, res } = createFakeReqRes({ method: 'GET' });
  await coinsHandler(req, res);
  assert.equal(res.statusCode, 401);
});
