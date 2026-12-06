// Dar / extender / quitar membresías desde USUARIOS (js/membership-admin.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { addPeriod, buildGrant, buildRevoke, expiringSoon, membershipState, periodLabel } from '../js/membership-admin.js';

const NOW = Date.parse('2026-01-31T15:00:00Z');
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();

test('addPeriod: días, semanas, meses y años (sin pasarse de fin de mes)', () => {
  assert.equal(addPeriod(NOW, 3, 'dias'), NOW + 3 * DAY);
  assert.equal(addPeriod(NOW, 2, 'semanas'), NOW + 14 * DAY);
  assert.equal(iso(addPeriod(NOW, 1, 'meses')), '2026-02-28T15:00:00.000Z');
  assert.equal(iso(addPeriod(NOW, 1, 'anios')), '2027-01-31T15:00:00.000Z');
  assert.equal(iso(addPeriod(Date.parse('2028-02-29T00:00:00Z'), 1, 'anios')), '2029-02-28T00:00:00.000Z');
  assert.equal(addPeriod(NOW, 0, 'dias'), null);
  assert.equal(addPeriod(NOW, 1.5, 'dias'), null);
  assert.equal(addPeriod(NOW, 1, 'siglos'), null);
});

test('membershipState: manual, PayPal y nada', () => {
  assert.equal(membershipState(null, NOW).canGrant, true);

  const manual = membershipState({ source: 'manual', tier: 'Platino', status: 'ACTIVE', paidThrough: iso(NOW + DAY) }, NOW);
  assert.deepEqual([manual.active, manual.label, manual.tier, manual.canGrant], [true, 'PLATINO', 'Platino', true]);
  assert.equal(membershipState({ source: 'manual', tier: 'Gold', status: 'ACTIVE', paidThrough: iso(NOW - 1) }, NOW).label, 'VENCIDA');
  assert.equal(membershipState({ source: 'manual', tier: 'Gold', status: 'REVOKED', paidThrough: iso(NOW + DAY) }, NOW).label, 'QUITADA');

  const paypal = membershipState({ source: 'paypal', status: 'ACTIVE', nextBillingTime: iso(NOW + 9 * DAY) }, NOW);
  assert.deepEqual([paypal.active, paypal.canGrant, paypal.label], [true, false, 'PAYPAL']);
  assert.equal(membershipState({ status: 'CANCELLED', paidThrough: iso(NOW + DAY) }, NOW).canGrant, false);
  assert.equal(membershipState({ status: 'CANCELLED', paidThrough: iso(NOW - DAY) }, NOW).canGrant, true);
});

test('buildGrant: nueva desde hoy; extender suma desde el vencimiento', () => {
  const fresh = buildGrant({ uid: 'u1', tier: 'Gold', amount: 1, unit: 'meses', note: '  Premio torneo ', adminUid: 'adm', now: NOW });
  assert.deepEqual(fresh.doc, { uid: 'u1', source: 'manual', tier: 'Gold', status: 'ACTIVE', paidThrough: '2026-02-28T15:00:00.000Z', grantedBy: 'adm', note: 'Premio torneo' });
  assert.equal(fresh.extended, false);

  const existing = { source: 'manual', tier: 'Gold', status: 'ACTIVE', paidThrough: iso(NOW + 10 * DAY) };
  const more = buildGrant({ uid: 'u1', existing, tier: 'Zafiro', amount: 1, unit: 'semanas', adminUid: 'adm', now: NOW });
  assert.equal(more.extended, true);
  assert.equal(more.doc.paidThrough, iso(NOW + 17 * DAY));
  assert.equal(more.doc.tier, 'Zafiro');

  // Una vencida o quitada arranca de nuevo desde hoy.
  const lapsed = buildGrant({ uid: 'u1', existing: { ...existing, status: 'REVOKED' }, tier: 'Gold', amount: 2, unit: 'dias', adminUid: 'adm', now: NOW });
  assert.equal(lapsed.doc.paidThrough, iso(NOW + 2 * DAY));
});

test('buildGrant: nunca encima de PayPal vigente, y valida los datos', () => {
  const paypal = { source: 'paypal', status: 'ACTIVE' };
  assert.match(buildGrant({ uid: 'u1', existing: paypal, tier: 'Gold', amount: 1, unit: 'meses', now: NOW }).error, /PayPal/);
  assert.match(buildGrant({ uid: 'u1', tier: 'Nula', amount: 1, unit: 'meses', now: NOW }).error, /nivel/);
  assert.match(buildGrant({ uid: 'u1', tier: 'Gold', amount: 0, unit: 'meses', now: NOW }).error, /duración/);
  assert.match(buildGrant({ uid: 'u1', tier: 'Gold', amount: 1, unit: 'x', now: NOW }).error, /días/);
  assert.match(buildGrant({ uid: '', tier: 'Gold', amount: 1, unit: 'meses', now: NOW }).error, /usuario/);
});

test('buildRevoke: solo las manuales', () => {
  assert.deepEqual(buildRevoke({ existing: { source: 'manual' }, adminUid: 'adm' }).doc, { status: 'REVOKED', revokedBy: 'adm' });
  assert.ok(buildRevoke({ existing: { source: 'paypal' }, adminUid: 'adm' }).error);
  assert.ok(buildRevoke({ existing: null, adminUid: 'adm' }).error);
});

test('expiringSoon: vigentes que vencen en 7 días, la más próxima primero', () => {
  const row = (id, until, active = true) => ({ id, membership: { active, until } });
  const rows = [row('a', NOW + 6 * DAY), row('b', NOW + 2 * DAY), row('c', NOW + 30 * DAY), row('d', NOW + DAY, false)];
  assert.deepEqual(expiringSoon(rows, { now: NOW }).map((r) => r.id), ['b', 'a']);

  // PayPal ACTIVE se renueva sola; una cancelada sí vence.
  const paypal = membershipState({ source: 'paypal', status: 'ACTIVE', nextBillingTime: iso(NOW + DAY) }, NOW);
  const cancelled = membershipState({ source: 'paypal', status: 'CANCELLED', paidThrough: iso(NOW + 3 * DAY) }, NOW);
  assert.deepEqual(
    expiringSoon([{ id: 'p', membership: paypal }, { id: 'c', membership: cancelled }], { now: NOW }).map((r) => r.id),
    ['c']
  );
  assert.equal(periodLabel(1, 'meses'), '1 mes');
  assert.equal(periodLabel(3, 'semanas'), '3 semanas');
});
