// Tests for js/refund-logic.js: which PayPal reservations the REEMBOLSOS
// view lists, the balance it shows, the amount validation, and the
// request it sends to /api/paypal/refund. No network: requestRefund()
// gets a fake fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REFUND_ENDPOINT,
  parseRefundAmount,
  netTotal,
  cashRefunds,
  refundInfo,
  refundRows,
  refundStatusLabel,
  refundTotals,
  requestRefund,
  saveManualRefund,
  voidManualRefund
} from '../js/refund-logic.js';
import { cashClosing, stillOwed } from '../js/cash-logic.js';
import { createFakeFirestore } from './helpers/fake-firestore.mjs';

const paypal = (overrides = {}, extra = {}) => ({
  id: 'r1',
  code: 'INR-1',
  date: '2026-06-16',
  time: '14:00',
  status: 'approved',
  pricing: { total: 400 },
  payment: {
    method: 'paypal',
    status: 'paid',
    totalHNL: 400,
    amountUSD: '16.00',
    exchangeRate: 25,
    paypalCaptureId: 'CAP-1',
    refundedHNL: 0,
    refundedUSD: '0.00',
    ...overrides
  },
  ...extra
});

test('refundInfo: only captured PayPal payments count', () => {
  assert.equal(refundInfo({ payment: { method: 'efectivo' } }), null);
  assert.equal(refundInfo({ payment: 'transferencia' }), null);
  assert.equal(refundInfo({}), null);
  // checkout started but never captured
  assert.equal(refundInfo(paypal({ status: 'pending', paypalCaptureId: null })), null);
  // expired/cancelled checkout released by the server
  assert.equal(refundInfo(paypal({ status: 'expired', paypalCaptureId: null })), null);

  const info = refundInfo(paypal());
  assert.equal(info.totalHNL, 400);
  assert.equal(info.remainingHNL, 400);
  assert.equal(info.refundable, true);
});

test('refundInfo: balance after partial and full refunds', () => {
  const partial = refundInfo(paypal({ status: 'partially_refunded', refundedHNL: 150.5 }));
  assert.equal(partial.remainingHNL, 249.5);
  assert.equal(partial.refundable, true);

  const full = refundInfo(paypal({ status: 'refunded', refundedHNL: 400 }));
  assert.equal(full.remainingHNL, 0);
  assert.equal(full.refundable, false);
});

test('refundInfo: falls back to pricing.total like the server does', () => {
  const info = refundInfo(paypal({ totalHNL: undefined }));
  assert.equal(info.totalHNL, 400);
});

test('refundStatusLabel: marks refunds PayPal still holds as pending', () => {
  assert.equal(refundStatusLabel(refundInfo(paypal())), 'PAGADO');
  assert.equal(
    refundStatusLabel(refundInfo(paypal({ status: 'refunded', refundedHNL: 400, lastRefundStatus: 'PENDING' }))),
    'REEMBOLSADO (PENDIENTE EN PAYPAL)'
  );
});

test('refundRows: filters and newest-first order', () => {
  const list = [
    paypal({}, { id: 'a', date: '2026-06-10' }),
    paypal({ status: 'refunded', refundedHNL: 400 }, { id: 'b', date: '2026-06-20' }),
    paypal({ status: 'partially_refunded', refundedHNL: 100 }, { id: 'c', date: '2026-06-15' }),
    { id: 'cash', payment: { method: 'efectivo' } }
  ];
  assert.deepEqual(refundRows(list, 'pending').map((x) => x.reservation.id), ['c', 'a']);
  assert.deepEqual(refundRows(list, 'refunded').map((x) => x.reservation.id), ['b', 'c']);
  assert.deepEqual(refundRows(list, 'all').map((x) => x.reservation.id), ['b', 'c', 'a']);
});

test('parseRefundAmount: empty or the whole balance means a full refund', () => {
  assert.deepEqual(parseRefundAmount('', 400), { amountHNL: null });
  assert.deepEqual(parseRefundAmount('400', 400), { amountHNL: null });
  assert.deepEqual(parseRefundAmount('150,5', 400), { amountHNL: 150.5 });
  assert.deepEqual(parseRefundAmount('99.999', 400), { amountHNL: 100 });
});

test('parseRefundAmount: rejects zero, negatives, junk and more than the balance', () => {
  for (const bad of ['0', '-5', 'abc', '400.01']) {
    assert.ok(parseRefundAmount(bad, 400).error, bad);
  }
});

const fakeUser = { getIdToken: async () => 'TOKEN' };

test('requestRefund: posts the admin token and omits amount for a full refund', async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ ok: true, status: 'COMPLETED', amountHNL: 400 }) };
  };

  await requestRefund({ user: fakeUser, reservationId: 'r1', fetchImpl });
  await requestRefund({ user: fakeUser, reservationId: 'r1', amountHNL: 150, fetchImpl });

  assert.equal(calls[0].url, REFUND_ENDPOINT);
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer TOKEN');
  assert.deepEqual(JSON.parse(calls[0].options.body), { reservationId: 'r1' });
  assert.deepEqual(JSON.parse(calls[1].options.body), { reservationId: 'r1', amountHNL: 150 });
});

test('requestRefund: surfaces the server error message', async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 409,
    json: async () => ({ error: 'Esta reserva ya fue reembolsada completamente.' })
  });
  await assert.rejects(
    requestRefund({ user: fakeUser, reservationId: 'r1', fetchImpl }),
    /ya fue reembolsada/
  );
  await assert.rejects(requestRefund({ user: null, reservationId: 'r1', fetchImpl }), /iniciar sesión/);
});

test('requestRefund: a non-JSON failure (proxy/HTML error page) still throws', async () => {
  const fetchImpl = async () => ({ ok: false, status: 502, json: async () => { throw new Error('html'); } });
  await assert.rejects(requestRefund({ user: fakeUser, reservationId: 'r1', fetchImpl }), /HTTP 502/);
});

/* ---------- efectivo y transferencia ---------- */

const at = (iso) => ({ toDate: () => new Date(iso) });
const cash = (extra = {}) => ({
  id: 'c1', status: 'approved', date: '2026-12-26', time: '15:00', duration: 1, pricing: { total: 400 },
  payment: { method: 'efectivo' }, paid: { at: at('2026-12-26T22:00:00Z'), amount: 400, method: 'efectivo' }, ...extra
});
const NOW = new Date('2026-12-26T23:00:00Z');
const save = (deps, extra = {}) =>
  saveManualRefund(deps, { reservationId: 'c1', amountHNL: 100, method: 'efectivo', date: '2026-12-26', user: { uid: 'u', email: 'a@x.test' }, refundId: 'm1', now: NOW, ...extra });

test('refundInfo: en el local solo si está PAGADA; transferencia si se aprobó o hay comprobante', () => {
  assert.equal(refundInfo(cash({ paid: null })), null);
  assert.deepEqual(refundInfo(cash()).methods, ['efectivo', 'transferencia']);
  const transfer = (extra) => refundInfo({ pricing: { total: 200 }, payment: { method: 'transferencia' }, ...extra });
  assert.equal(transfer({ status: 'approved' }).remainingHNL, 200);
  assert.equal(transfer({ status: 'pending' }), null);
  assert.equal(transfer({ status: 'rejected' }), null);
  assert.equal(transfer({ status: 'rejected', paymentProof: { path: 'x' } }).remainingHNL, 200);
  assert.equal(transfer({ status: 'cancelled', confirmation: { approvedAt: 1 } }).methods[0], 'transferencia');
});

test('reembolso manual: baja la venta y la caja del día, y no pasa del saldo', async () => {
  const { deps, get } = createFakeFirestore({ reservations: { c1: cash() } });
  await save(deps);
  const r = { id: 'c1', ...get('reservations', 'c1') };
  assert.equal(netTotal(r), 300);
  assert.equal(stillOwed(r), 0);
  assert.equal(refundInfo(r).remainingHNL, 300);
  assert.deepEqual(r.payment.cashRefundDays, ['2026-12-26']);
  assert.equal(r.payment.status, undefined);
  const day = cashClosing({ reservations: [r], date: '2026-12-26' });
  assert.equal(day.refundsCash, 100);
  assert.equal(day.expected, 300);
  await assert.rejects(save(deps, { amountHNL: 301, refundId: 'm2' }), /saldo ahora es L 300/);
  await assert.rejects(save(deps, { amountHNL: 0, refundId: 'm2' }));
  assert.throws(() => save(deps, { date: '2026-12-27' }), /fecha/);
  assert.throws(() => save(deps, { method: 'paypal' }), /cómo/);
});

test('cancelada y devuelta entera en efectivo: la caja queda en cero', async () => {
  const { deps, get } = createFakeFirestore({ reservations: { c1: cash({ status: 'cancelled' }) } });
  await save(deps, { amountHNL: 400 });
  const day = cashClosing({ reservations: [{ id: 'c1', ...get('reservations', 'c1') }], date: '2026-12-26' });
  assert.deepEqual([day.reservationsCash, day.refundsCash, day.expected, day.fromFund], [400, 400, 0, 0]);
});

test('por transferencia no sale de la caja; quitarlo deja todo como estaba', async () => {
  const { deps, get } = createFakeFirestore({ reservations: { c1: cash({ payment: 'efectivo' }) } });
  await save(deps, { method: 'transferencia' });
  let r = { id: 'c1', ...get('reservations', 'c1') };
  assert.equal(r.payment.method, 'efectivo');
  assert.deepEqual(cashRefunds([r], '2026-12-26'), []);
  assert.deepEqual(refundTotals([r]), { paypal: 0, efectivo: 0, transferencia: 100 });
  await voidManualRefund(deps, { reservationId: 'c1', refundId: 'm1', user: { uid: 'u' } });
  r = { id: 'c1', ...get('reservations', 'c1') };
  assert.equal(netTotal(r), 400);
  assert.equal(r.payment.refunds[0].voided, true);
  assert.deepEqual(refundTotals([r]), { paypal: 0, efectivo: 0, transferencia: 0 });
  await assert.rejects(voidManualRefund(deps, { reservationId: 'c1', refundId: 'm1', user: { uid: 'u' } }));
});

test('le bajaron una hora y se le devolvió la diferencia: queda lo que vale ahora', () => {
  assert.equal(netTotal(cash({ pricing: { total: 200 }, payment: { method: 'efectivo', refundedHNL: 200 } })), 200);
});

test('PayPal devuelto en efectivo: el resto ya no va por PayPal', async () => {
  const { deps, get } = createFakeFirestore({ reservations: { c1: paypal({}, { id: 'c1' }) } });
  assert.equal(refundInfo(paypal()).methods[0], 'paypal');
  await save(deps);
  const info = refundInfo(get('reservations', 'c1'));
  assert.equal(info.paymentStatus, 'partially_refunded');
  assert.deepEqual(info.methods, ['efectivo', 'transferencia']);
  await save(deps, { amountHNL: 300, refundId: 'm2' });
  assert.equal(get('reservations', 'c1').payment.status, 'refunded');
});

test('refundRows due: rechazadas o canceladas con plata sin devolver', () => {
  const list = [cash({ id: 'ok' }), cash({ id: 'x', status: 'cancelled' }), cash({ id: 'y', status: 'cancelled', payment: { method: 'efectivo', refundedHNL: 400 } })];
  assert.deepEqual(refundRows(list, 'due').map((x) => x.reservation.id), ['x']);
});
