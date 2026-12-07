// Ocupación, EXPORTAR RESERVAS, APROBAR PENDIENTES y el registro de
// actividad (js/admin-insights.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { bulkApprovable, describeLog, filterLog, logEntry, occupancyHeatmap, reservationsCsv } from '../js/admin-insights.js';

test('occupancyHeatmap: simuladores ocupados en promedio por día y hora', () => {
  const r = (date, time, duration, rigs, status = 'approved') => ({ date, time, duration, status, rigs: Array.from({ length: rigs }, (_, i) => ({ id: `r${i}` })) });
  // Dos miércoles en el rango (2 y 9 de diciembre de 2026).
  const map = occupancyHeatmap([
    r('2026-12-02', '15:00', 2, 2),
    r('2026-12-09', '15:30', 1, 1),
    r('2026-12-09', '18:00', 1, 3, 'pending'),
    r('2026-12-09', '18:00', 1, 3, 'cancelled'),
    r('2026-12-20', '18:00', 1, 3)
  ], { from: '2026-12-01', to: '2026-12-15' });
  assert.deepEqual(map.cells, { 3: { 15: 1.5, 16: 1.5 } });
  assert.equal(map.max, 1.5);
  assert.deepEqual(map.hours, [15, 16]);
  assert.equal(map.weeks, 2);

  const withPending = occupancyHeatmap([r('2026-12-09', '18:00', 1, 3, 'pending')], { from: '2026-12-01', to: '2026-12-15', includePending: true });
  assert.deepEqual(withPending.cells, { 3: { 18: 1.5 } });
});

test('reservationsCsv: ordenado, con la oferta y a prueba de fórmulas', () => {
  const csv = reservationsCsv([
    { id: 'b', code: 'IN-2', date: '2026-12-09', time: '16:00', duration: 2, status: 'approved', customer: { name: '=HYPERLINK("x")', phone: '9999-8888' }, rigs: [{ name: 'Standard 1' }, { name: 'Premium 1' }], payment: { method: 'paypal' }, pricing: { total: 600, appliedDeal: { kind: 'tuesday', name: 'Martes 50%', savings: 600 } } },
    { id: 'a', code: 'IN-1', date: '2026-12-08', time: '15:00', status: 'pending', source: 'admin', customer: { name: 'Ana' }, rigs: [], payment: 'efectivo', pricing: { total: 200 } }
  ]);
  const lines = csv.replace('﻿', '').split('\r\n');
  assert.equal(lines[0], 'CODIGO,FECHA,HORA,HORAS,CLIENTE,TELEFONO,CORREO,SIMULADORES,ESTADO,NO-SHOW,PAGO,OFERTA,DESCUENTO,TOTAL,ORIGEN');
  assert.match(lines[1], /^IN-1,08\/12\/2026,15:00,1,Ana,,,,PENDIENTE,,EFECTIVO,,0\.00,200\.00,PANEL$/);
  assert.match(lines[2], /^IN-2,09\/12\/2026,16:00,2,"'=HYPERLINK\(""x""\)",9999-8888,,Standard 1 \+ Premium 1,APROBADA,,PAYPAL,Martes 50%,600\.00,600\.00,SITIO$/);
});

test('bulkApprovable: pendientes que no son transferencia', () => {
  const list = [
    { id: 'a', status: 'pending', payment: { method: 'efectivo' } },
    { id: 'b', status: 'pending', payment: { method: 'transferencia' } },
    { id: 'c', status: 'approved', payment: { method: 'efectivo' } },
    { id: 'd', status: 'pending', payment: 'tarjeta' }
  ];
  assert.deepEqual(bulkApprovable(list).map((r) => r.id), ['a', 'd']);
});

test('logEntry / describeLog / filterLog', () => {
  const entry = logEntry({ action: 'membershipGrant', admin: { uid: 'adm', email: 'jefe@x.hn' }, target: { type: 'user', id: 'u1', label: 'Ana Paz' }, details: 'Gold · 1 mes' });
  assert.deepEqual(entry, { action: 'membershipGrant', adminUid: 'adm', adminEmail: 'jefe@x.hn', targetType: 'user', targetId: 'u1', targetLabel: 'Ana Paz', details: 'Gold · 1 mes' });
  assert.equal(describeLog(entry), 'DIO MEMBRESÍA · Ana Paz · Gold · 1 mes');
  assert.equal(logEntry({ action: 'hackear' }).action, 'settings');
  assert.equal(filterLog([entry], 'ana').length, 1);
  assert.equal(filterLog([entry], 'jefe@').length, 1);
  assert.equal(filterLog([entry], 'pedro').length, 0);
});

test('las acciones nuevas de ACTIVIDAD se describen (y no caen en "settings")', async () => {
  const { LOG_ACTIONS } = await import('../js/admin-insights.js');
  for (const action of ['saleCreate', 'saleVoid', 'rigCreate', 'rigUpdate', 'rigDelete', 'productCreate', 'productUpdate', 'productToggle', 'productDelete', 'lockdownCreate', 'lockdownDelete', 'botSettings']) {
    const entry = logEntry({ action, admin: { uid: 'a', email: 'a@x' }, target: { type: 'sale', label: 'X' } });
    assert.equal(entry.action, action);
    assert.ok(describeLog(entry).startsWith(LOG_ACTIONS[action]));
  }
});
