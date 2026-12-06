// El precio que muestran y guardan NUEVA RESERVA y EDITAR RESERVA
// (quoteReservation en js/reservation-logic.js), con el mismo motor que el
// sitio (js/pricing-engine.js). Sin Firestore ni DOM.
//
// Lo que esta pasada arregla: EDITAR RESERVA volvía a calcular el precio
// "a la vieja" (solo martes) y le borraba al cliente el descuento de su
// membresía o de su promoción.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReservationRigs,
  dealLabel,
  normalizePromotions,
  panelPromotions,
  pricingChanged,
  quoteReservation,
  rigPricePerHour
} from '../js/reservation-logic.js';

// Fechas fijas: los casos de martes nunca caen en otro día.
const TUESDAY = '2026-06-16';
const WEDNESDAY = '2026-06-17';
const THURSDAY = '2026-06-18';

const PRICES = { standard: 200, premium: 400 };
const RIGS = [
  { id: 'std-1', name: 'Sim 1', type: 'standard', order: 1 },
  { id: 'std-2', name: 'Sim 2', type: 'standard', order: 2 },
  { id: 'prem-1', name: 'Sim 9', type: 'premium', order: 9 }
];

const quote = (over = {}) => quoteReservation({
  rigs: RIGS, selectedIds: ['std-1'], duration: 1, date: WEDNESDAY, time: '15:00', prices: PRICES, ...over
});

test('rigPricePerHour: lo que trae el rig, y si no, los del sitio (200 / 400)', () => {
  assert.equal(rigPricePerHour({ type: 'standard' }), 200);
  assert.equal(rigPricePerHour({ type: 'PREMIUM' }), 400);
  assert.equal(rigPricePerHour({}), 200);
  assert.equal(rigPricePerHour({ type: 'premium', pricePerHour: 350 }), 350);
  assert.equal(rigPricePerHour({ type: 'standard', pricePerHour: 0 }), 0);
});

test('quoteReservation: suma cada simulador marcado por hora', () => {
  const { pricing, selectedRigs } = quote({ selectedIds: ['std-1', 'prem-1'], duration: 2 });
  assert.equal(pricing.total, 1200);
  assert.equal(pricing.appliedDeal, null);
  assert.deepEqual(selectedRigs.map((rig) => rig.id), ['std-1', 'prem-1']);
  assert.equal(quote({ selectedIds: [] }).pricing.total, 0);
});

test('quoteReservation: martes 50% (y apagado con tuesday=false)', () => {
  const { pricing } = quote({ date: TUESDAY, selectedIds: ['std-1', 'prem-1'], duration: 2 });
  assert.equal(pricing.total, 600);
  assert.equal(pricing.tuesdayPromotionApplied, true);
  assert.equal(pricing.beforeTuesdayDiscount, 1200);
  assert.equal(dealLabel(pricing), 'MARTES 50%');
  assert.equal(quote({ date: TUESDAY, tuesday: false }).pricing.total, 200);
});

test('quoteReservation: las promociones automáticas del panel (sin código ni límite)', () => {
  const promos = normalizePromotions([
    { id: 'jue', name: 'Jueves Premium', active: true, kind: 'price', value: 230, daysOfWeek: [4], simulatorTypes: ['premium'] },
    { id: 'vip', name: 'VIP', active: true, kind: 'percent', value: 90, code: 'VIP' },
    { id: 'cupo', name: 'Cupo', active: true, kind: 'percent', value: 90, maxUses: 10 },
    { id: 'off', name: 'Apagada', active: false, kind: 'percent', value: 90 }
  ]);
  assert.deepEqual(panelPromotions(promos).map((p) => p.id), ['jue']);

  const { pricing } = quote({ date: THURSDAY, selectedIds: ['prem-1'], duration: 2, promotions: promos });
  assert.equal(pricing.total, 460);
  assert.equal(dealLabel(pricing), 'JUEVES PREMIUM');
});

test('pricingChanged: solo fecha, hora, duración y simuladores', () => {
  const r = { date: WEDNESDAY, time: '15:00', duration: 2, rigs: [{ id: 'std-1' }, { id: 'prem-1' }] };
  assert.equal(pricingChanged(r, { date: WEDNESDAY, time: '15:00', duration: 2, rigIds: ['prem-1', 'std-1'] }), false);
  assert.equal(pricingChanged(r, { date: THURSDAY, time: '15:00', duration: 2, rigIds: ['prem-1', 'std-1'] }), true);
  assert.equal(pricingChanged(r, { date: WEDNESDAY, time: '16:00', duration: 2, rigIds: ['prem-1', 'std-1'] }), true);
  assert.equal(pricingChanged(r, { date: WEDNESDAY, time: '15:00', duration: 1, rigIds: ['prem-1', 'std-1'] }), true);
  assert.equal(pricingChanged(r, { date: WEDNESDAY, time: '15:00', duration: 2, rigIds: ['std-1'] }), true);
});

/* ------------------------------ EDITAR ------------------------------ */

const memberReservation = {
  id: 'res-1', uid: 'uid-1', date: WEDNESDAY, time: '15:00', duration: 2, rigs: [{ id: 'std-1' }],
  pricing: {
    base: 400, discount: 400, penalty: 0, total: 0,
    appliedDeal: { kind: 'membership', promoId: null, name: 'Membresía Gold', code: null, savings: 400 },
    membershipApplied: true, membershipTier: 'Gold', membershipDiscountPercent: 10,
    membershipFreeHours: 2, membershipFreeValue: 400, membershipDiscount: 0, beforeMembershipDiscount: 400
  }
};

test('EDITAR sin tocar fecha/hora/simuladores: el precio guardado queda igual (no se pierde la membresía)', () => {
  const result = quote({ selectedIds: ['std-1'], duration: 2, original: memberReservation });
  assert.equal(result.kept, true);
  assert.equal(result.pricing, memberReservation.pricing);
});

test('EDITAR cambiando la hora: se recalcula con la membresía y nunca más horas gratis de las que le quedan', () => {
  // A Gold le quedan 3 horas este mes sin contar esta reserva; la nueva usa 3 horas.
  const result = quote({ selectedIds: ['std-1'], duration: 3, time: '16:00', original: memberReservation, membership: { tier: 'Gold', freeHoursLeft: 3 } });
  assert.equal(result.kept, false);
  assert.equal(result.pricing.membershipFreeHours, 3);
  assert.equal(result.pricing.total, 0);

  // Si solo le queda 1: 1 gratis + 10% de las otras 2.
  const tight = quote({ selectedIds: ['std-1'], duration: 3, time: '16:00', original: memberReservation, membership: { tier: 'Gold', freeHoursLeft: 1 } });
  assert.equal(tight.pricing.membershipFreeHours, 1);
  assert.equal(tight.pricing.total, 360);
  assert.equal(dealLabel(tight.pricing), 'MEMBRESÍA GOLD · 1 H GRATIS · 10%');
});

test('EDITAR una reserva con código: el trato se respeta aunque la promo tenga código, límite o esté apagada', () => {
  const promos = normalizePromotions([
    { id: 'vip', name: 'VIP', active: false, kind: 'percent', value: 30, code: 'VIP30', maxUses: 1, daysOfWeek: [3, 4] }
  ]);
  const original = {
    id: 'res-2', date: WEDNESDAY, time: '15:00', duration: 1, rigs: [{ id: 'std-1' }],
    pricing: { base: 200, discount: 60, penalty: 0, total: 140, appliedDeal: { kind: 'promo', promoId: 'vip', name: 'VIP', code: 'VIP30', savings: 60 } }
  };

  const moved = quote({ date: THURSDAY, duration: 2, promotions: promos, original });
  assert.equal(moved.pricing.total, 280);
  assert.equal(moved.pricing.appliedDeal.promoId, 'vip');

  // Pasada a un día en que la promo no corre: precio normal (o la mejor que haya).
  const friday = quote({ date: '2026-06-19', promotions: promos, original });
  assert.equal(friday.pricing.total, 200);
  assert.equal(friday.pricing.appliedDeal, null);
});

test('buildReservationRigs: guarda nombre, tipo, número y precio del momento', () => {
  const rigs = buildReservationRigs([
    { id: 'prem-1', name: 'Lo que sea', type: 'Premium', order: 9 },
    { id: 'std-3', name: 'Sim 3', type: 'standard', order: 3, pricePerHour: 275 }
  ]);

  assert.deepEqual(rigs, [
    { id: 'prem-1', rigId: 'prem-1', name: 'Premium 1', type: 'premium', number: 1, pricePerHour: 400 },
    { id: 'std-3', rigId: 'std-3', name: 'Standard 3', type: 'standard', number: 3, pricePerHour: 275 }
  ]);
});
