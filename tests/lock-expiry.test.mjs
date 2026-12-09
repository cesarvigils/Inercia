// Doble reserva (dic 2026): el lock de una reserva PAGADA por PayPal seguía
// con el vencimiento de 15 min del checkout, y el de las demás vencía a la
// hora de inicio. Pasado eso, otro cliente podía reservar encima. Ahora el
// vencimiento solo cuenta para el checkout de PayPal sin pagar.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createFakeFirestore, mockFirebaseAdmin } from './helpers/fake-firestore.mjs';

const fake = createFakeFirestore({
  reservations: [
    { id: 'paid', uid: 'u1', status: 'approved' },
    { id: 'waiting', uid: 'u2', status: 'pending' },
    { id: 'checkout', uid: 'u3', status: 'payment_pending' },
    { id: 'gone', uid: 'u4', status: 'cancelled' }
  ]
});
mock.module('../api/_lib/firebase-admin.js', mockFirebaseAdmin(fake));
const { findBlockingLocks } = await import('../api/_lib/reservations.js');

const past = { toMillis: () => Date.now() - 60_000 };
const future = { toMillis: () => Date.now() + 60_000 };
const lock = (id, data) => ({ id, exists: true, data: () => data });
const getAll = (...refs) => Promise.all(refs.map((ref) => ref.get()));
const blockingIds = async (locks, uid = null) => (await findBlockingLocks(locks, { getAll, uid })).blocking.map((l) => l.id);

test('an approved booking keeps blocking after its lock expiresAt passed', async () => {
  assert.deepEqual(await blockingIds([lock('a', { reservationId: 'paid', expiresAt: past })]), ['a']);
});

test('a pending (transfer) booking keeps blocking after expiresAt', async () => {
  assert.deepEqual(await blockingIds([lock('b', { reservationId: 'waiting', expiresAt: past })]), ['b']);
});

test('an unpaid PayPal checkout stops blocking when its 15 minutes are up', async () => {
  assert.deepEqual(await blockingIds([lock('c', { reservationId: 'checkout', expiresAt: past })]), []);
  assert.deepEqual(await blockingIds([lock('c', { reservationId: 'checkout', expiresAt: future })]), ['c']);
});

test("the customer's own live checkout is not blocking (it gets cancelled)", async () => {
  const result = await findBlockingLocks([lock('c', { reservationId: 'checkout', expiresAt: future })], { getAll, uid: 'u3' });
  assert.deepEqual(result.blocking, []);
  assert.deepEqual(result.ownPendingIds, ['checkout']);
});

test('a cancelled booking never blocks; a lock with no reservation follows expiresAt', async () => {
  assert.deepEqual(await blockingIds([lock('d', { reservationId: 'gone', expiresAt: future })]), []);
  assert.deepEqual(await blockingIds([lock('e', { expiresAt: past }), lock('f', { expiresAt: future }), lock('g', {})]), ['f', 'g']);
});
