// PROMOS en el panel (js/promo-logic.js) y que el motor del panel sea el
// mismo que el del sitio (js/pricing-engine.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPromoPayload, isLegacyPromo, promoFormValues, promoResults, promoStatus } from '../js/promo-logic.js';
import { normalizePromo, priceBooking } from '../js/pricing-engine.js';

const ALL = [0, 1, 2, 3, 4, 5, 6];
const form = (over = {}) => ({ name: 'Jueves 40%', kind: 'percent', value: '40', daysOfWeek: [4], simulatorType: 'all', active: true, ...over });

test('buildPromoPayload: % por día', () => {
  assert.deepEqual(buildPromoPayload(form()).doc, {
    name: 'Jueves 40%', kind: 'percent', active: true, value: 40, daysOfWeek: [4],
    startDate: null, endDate: null, startTime: null, endTime: null, simulatorTypes: [],
    code: null, maxUses: null, maxUsesPerCustomer: null
  });
});

test('buildPromoPayload: precio por hora solo Premium, combos, happy hour y código', () => {
  const premium = buildPromoPayload(form({ kind: 'price', value: '230', simulatorType: 'premium' })).doc;
  assert.deepEqual([premium.kind, premium.value, premium.simulatorTypes], ['price', 230, ['premium']]);

  const combo = buildPromoPayload(form({ kind: 'comboRigs', value: '', buy: '2', pay: '1', daysOfWeek: ALL })).doc;
  assert.deepEqual([combo.buy, combo.pay, combo.daysOfWeek, combo.value], [2, 1, [], undefined]);

  const happy = buildPromoPayload(form({ startTime: '14:00', endTime: '16:00' })).doc;
  assert.deepEqual([happy.startTime, happy.endTime], ['14:00', '16:00']);

  const coded = buildPromoPayload(form({ code: ' vip 30 ', maxUses: '50', maxUsesPerCustomer: '1' })).doc;
  assert.deepEqual([coded.code, coded.maxUses, coded.maxUsesPerCustomer], ['VIP30', 50, 1]);
});

test('buildPromoPayload: errores claros', () => {
  const err = (over, opts) => buildPromoPayload(form(over), opts).error;
  assert.match(err({ name: ' ' }), /nombre/);
  assert.match(err({ value: '120' }), /1% a 100%/);
  assert.match(err({ kind: 'comboHours', buy: '3', pay: '3' }), /4x3/);
  assert.match(err({ daysOfWeek: [] }), /día/);
  assert.match(err({ startDate: '2026-12-10', endDate: '2026-12-01' }), /anterior/);
  assert.match(err({ startTime: '14:00', endTime: '' }), /desde y hasta/);
  assert.match(err({ startTime: '16:00', endTime: '14:00' }), /después/);
  assert.match(err({ code: 'a b' }), /código/);
  assert.match(err({ code: 'VIP30' }, { others: [{ id: 'x', name: 'Otra', code: 'vip30' }] }), /Otra/);
  assert.equal(err({ code: 'VIP30' }, { others: [{ id: 'self', code: 'VIP30' }], selfId: 'self' }), undefined);
  assert.match(err({ maxUses: '0' }), /límites/);
});

test('la promo vieja martes-50 se lee y se pasa al formato nuevo al editarla', () => {
  const legacy = { id: 'martes-50', dayOfWeek: '2', appliesTo: ['standard', 'premium'], name: 'Martes 50%', discountType: 'percentage', discountValue: '50', active: false };
  assert.equal(isLegacyPromo(legacy), true);
  const values = promoFormValues(legacy);
  assert.deepEqual([values.kind, values.value, values.daysOfWeek, values.simulatorType, values.active], ['percent', 50, [2], 'all', false]);
  const saved = buildPromoPayload(values).doc;
  assert.equal(isLegacyPromo(saved), false);
  assert.deepEqual(normalizePromo(saved, 'martes-50'), { ...normalizePromo(legacy, 'martes-50') });
});

test('promoStatus', () => {
  const doc = buildPromoPayload(form()).doc;
  assert.equal(promoStatus(doc, '2026-12-06'), 'on');
  assert.equal(promoStatus({ ...doc, active: false }, '2026-12-06'), 'off');
  assert.equal(promoStatus({ ...doc, startDate: '2026-12-10' }, '2026-12-06'), 'scheduled');
  assert.equal(promoStatus({ ...doc, endDate: '2026-12-01' }, '2026-12-06'), 'ended');
  assert.equal(promoStatus({ kind: 'percent', value: 500 }, '2026-12-06'), 'invalid');
});

test('promoResults: usos vivos, lempiras descontados y cobrado', () => {
  const r = (status, savings, total, uid) => ({ status, uid, pricing: { total, appliedDeal: { savings } } });
  assert.deepEqual(promoResults([r('approved', 60, 140, 'a'), r('pending', 40, 160, 'b'), r('cancelled', 100, 100, 'c'), r('approved', 60, 140, 'a')]), {
    uses: 3, approved: 2, discounted: 160, revenue: 280, customers: 2
  });
});

test('el panel cobra igual que el sitio (mismo motor)', () => {
  const promo = normalizePromo(buildPromoPayload(form({ kind: 'comboRigs', buy: '2', pay: '1', daysOfWeek: ALL })).doc, 'p');
  const pricing = priceBooking({ rigs: [{ type: 'standard' }, { type: 'premium' }], duration: 2, date: '2026-12-09', time: '15:00', prices: { standard: 200, premium: 400 }, promotions: [promo] });
  assert.equal(pricing.total, 800);
});
