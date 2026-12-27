// js/format.js: los formatos que antes estaban copiados en cada vista.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dayName, fdate, ftime, ftimeCustomer, minutesToTime, money, paymentMethodOf, plural, reservationTotal, statusLabel, todayIn } from '../js/format.js';

test('fechas y horas', () => {
  assert.equal(fdate('2026-12-07'), '07/12/2026');
  assert.equal(fdate(''), 'N/D');
  assert.equal(ftime('14:00'), '2:00 PM');
  assert.equal(ftime('00:30'), '12:30 AM');
  assert.equal(ftimeCustomer('14:00'), '2:00 p. m.');
  assert.equal(minutesToTime(15 * 60 + 30), '15:30');
  assert.equal(dayName('2026-12-07'), 'LUNES');
});

test('hoy es el de Honduras, no el de la computadora', () => {
  // 7 dic 00:30 UTC = 6 dic 18:30 en Tegucigalpa.
  assert.equal(todayIn(new Date(Date.UTC(2026, 11, 7, 0, 30))), '2026-12-06');
  assert.equal(todayIn(new Date(Date.UTC(2026, 11, 7, 7, 0))), '2026-12-07');
});

test('dinero, plurales, estado, pago y total', () => {
  assert.equal(money(1234.5), 'L 1,234.50');
  assert.equal(money(1234), 'L 1,234');
  assert.equal(plural(1, 'reserva', 'reservas'), '1 reserva');
  assert.equal(plural(3, 'reserva', 'reservas'), '3 reservas');
  assert.equal(statusLabel({ status: 'approved' }), 'APROBADA');
  assert.equal(statusLabel({ status: 'approved', noShow: true }), 'NO-SHOW');
  assert.equal(paymentMethodOf({ payment: 'Transferencia' }), 'transferencia');
  assert.equal(paymentMethodOf({ payment: { method: 'paypal' } }), 'paypal');
  assert.equal(reservationTotal({ pricing: { total: 400 }, total: 1 }), 400);
  assert.equal(reservationTotal({ total: '250' }), 250);
});
