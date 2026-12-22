// VENTAS: custom date range, payment-method breakdown, CSV export, and the
// filter buttons no longer stealing REEMBOLSOS' clicks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSalesRows, countsAsSale, isInSalesRange, matchesPaymentFilter, paymentBreakdown, paymentLabel, salesCsv } from '../js/sales-logic.js';

const NOW = new Date(2026, 5, 17, 15, 30);

test('PERSONALIZADO includes both ends of the range, in local dates', () => {
  const custom = { from: '2026-03-01', to: '2026-03-31' };
  assert.equal(isInSalesRange(new Date(2026, 2, 1, 0, 0), 'custom', NOW, custom), true);
  assert.equal(isInSalesRange(new Date(2026, 2, 31, 23, 59), 'custom', NOW, custom), true);
  assert.equal(isInSalesRange(new Date(2026, 1, 28, 23, 59), 'custom', NOW, custom), false);
  assert.equal(isInSalesRange(new Date(2026, 3, 1, 0, 0), 'custom', NOW, custom), false);
  assert.equal(isInSalesRange(new Date(2025, 0, 1), 'custom', NOW, { to: '2026-01-01' }), true);
});

test('paymentBreakdown totals by method, biggest first', () => {
  const rows = [
    { paymentMethod: 'efectivo', total: 100 },
    { paymentMethod: 'tarjeta', total: 500 },
    { paymentMethod: 'efectivo', total: 150 },
    { paymentMethod: 'paypal', total: 50 }
  ];
  assert.deepEqual(paymentBreakdown(rows), [
    { label: 'TARJETA', total: 500, count: 1 },
    { label: 'EFECTIVO', total: 250, count: 2 },
    { label: 'PAYPAL', total: 50, count: 1 }
  ]);
  assert.equal(paymentLabel({ method: 'transferencia' }), 'TRANSFERENCIA');
  assert.equal(paymentLabel(undefined), 'N/D');
});

test('salesCsv has a BOM, a header, quoted commas and neutralised formulas', () => {
  const csv = salesCsv([
    { date: new Date(2026, 5, 17, 10), description: 'Pepsi, lata', quantity: 2, paymentMethod: 'efectivo', type: 'manual', total: 60 },
    { date: new Date(2026, 5, 16, 10, 5), description: '=HYPERLINK("x")', paymentMethod: 'tarjeta', type: 'reservation', total: 200, by: 'SITIO' },
    { date: new Date(2026, 5, 16, 11), description: 'Anulada', paymentMethod: 'efectivo', type: 'manual', total: 99, voided: true }
  ]);
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[0], 'FECHA,HORA,CONCEPTO,METODO,ORIGEN,POR,TOTAL');
  assert.equal(lines[1], '2026-06-17,10:00,"2 Pepsi, latas",EFECTIVO,MANUAL,,60.00');
  assert.equal(lines[2], `2026-06-16,10:05,"'=HYPERLINK(""x"")",TARJETA,RESERVA,SITIO,200.00`);
  assert.equal(lines.length, 3, 'voided sales are left out of the CSV');
});

test('buildSalesRows: approved reservations + manual sales, with who registered them', () => {
  const rows = buildSalesRows({
    reservations: [
      { id: 'r1', status: 'approved', code: 'A1', customer: { name: 'Ana' }, pricing: { total: 400 }, payment: { method: 'paypal' }, uid: 'u1', confirmation: { approvedAt: new Date(2026, 5, 1, 9) } },
      { id: 'r2', status: 'approved', code: 'A2', pricing: { total: 200 }, payment: 'efectivo', confirmation: { approvedBy: 'adm1', approvedAt: new Date(2026, 5, 2) } },
      { id: 'r3', status: 'pending', pricing: { total: 999 } }
    ],
    sales: [
      { id: 's1', description: 'Pepsi', total: '30', paymentMethod: 'efectivo', createdBy: 'adm1', createdAt: new Date(2026, 5, 3) },
      { id: 's2', description: 'Agua', total: 20, paymentMethod: 'tarjeta', createdByEmail: 'b@x.test', createdAt: new Date(2026, 5, 3), voided: true }
    ],
    adminEmails: { adm1: 'a@x.test' }
  });
  assert.deepEqual(rows.map((r) => [r.id, r.type, r.total, r.by]), [
    ['r1', 'reservation', 400, 'SITIO'],
    ['r2', 'reservation', 200, 'a@x.test'],
    ['s1', 'manual', 30, 'a@x.test'],
    ['s2', 'manual', 20, 'b@x.test']
  ]);
  assert.equal(rows[0].paymentMethod, 'paypal');
  assert.deepEqual(rows.filter(countsAsSale).map((r) => r.id), ['r1', 'r2', 's1']);
  assert.deepEqual(rows.filter((r) => matchesPaymentFilter(r, 'efectivo')).map((r) => r.id), ['r2', 's1']);
  assert.equal(rows.filter((r) => matchesPaymentFilter(r, '')).length, 4);
});

test('VENTAS filters are bound by [data-range], not every .filter button', () => {
  const admin = readFileSync(new URL('../js/ventas-view.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(admin, /\$\$\(\s*["']\.filter["']\s*\)/);
  assert.match(admin, /\$\$\(\s*["']\[data-range\]["']\s*\)/);
  // The REEMBOLSOS buttons share the .filter style but not data-range.
  assert.doesNotMatch(html, /data-refund-filter="[^"]*"[^>]*data-range/);
});

test('VENTAS counts what is left after a refund', () => {
  const rows = buildSalesRows({
    reservations: [
      { id: 'part', status: 'approved', code: 'A', pricing: { total: 400 }, payment: { method: 'paypal', refundedHNL: 150 } },
      { id: 'full', status: 'approved', code: 'B', pricing: { total: 200 }, payment: { method: 'paypal', refundedHNL: 200 } },
      { id: 'none', status: 'approved', code: 'C', pricing: { total: 200 }, payment: 'transferencia' }
    ]
  });
  assert.deepEqual(rows.map((row) => row.total), [250, 0, 200]);
  assert.deepEqual(rows.map((row) => row.description), ['Reserva A · CON REEMBOLSO', 'Reserva B · CON REEMBOLSO', 'Reserva C']);
});
