// lib/pricing-engine.js: una sola oferta por reserva (martes, promoción o
// membresía), la que más ahorra. El panel admin tiene una copia idéntica
// (rama admin, js/pricing-engine.js) con estas mismas pruebas.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bookingUnits,
  dealCandidates,
  describePromo,
  normalizeCode,
  normalizePromo,
  priceBooking,
  promoRunsOn,
  promoSavings,
  publicPromo
} from '../lib/pricing-engine.js';

const PRICES = { standard: 200, premium: 400 };
const STD = { id: 's1', type: 'standard' };
const STD2 = { id: 's2', type: 'standard' };
const STD3 = { id: 's3', type: 'standard' };
const PREM = { id: 'p1', type: 'premium' };

// Fechas fijas (el motor no mira "hoy").
const TUE = '2026-12-08';
const WED = '2026-12-09';
const THU = '2026-12-10';

const promo = (fields) => normalizePromo({ active: true, name: 'Promo', ...fields }, fields.id || 'promo');
const units = (rigs, duration = 1, time = '15:00') => bookingUnits({ rigs, duration, time, prices: PRICES });
const price = (input) => priceBooking({ prices: PRICES, time: '15:00', duration: 1, date: WED, promotions: [], ...input });


/* ---------------------------- formatos ---------------------------- */

test('normalizePromo: lee el formato viejo del panel (promotions/martes-50)', () => {
  const legacy = normalizePromo({
    dayOfWeek: '2',
    appliesTo: ['standard', 'premium'],
    name: 'Martes 50%',
    discountType: 'percentage',
    discountValue: '50',
    active: false
  }, 'martes-50');
  assert.deepEqual(legacy, {
    id: 'martes-50', name: 'Martes 50%', active: false, kind: 'percent', value: 50, buy: null, pay: null,
    daysOfWeek: [2], startDate: null, endDate: null, startTime: null, endTime: null,
    simulatorTypes: null, code: null, maxUses: null, maxUsesPerCustomer: null
  });
  // Inactiva: no corre nunca.
  assert.equal(promoRunsOn(legacy, TUE), false);
  assert.equal(promoRunsOn({ ...legacy, active: true }, TUE), true);
  assert.equal(promoRunsOn({ ...legacy, active: true }, WED), false);
});

test('normalizePromo: lee el formato viejo del servidor y descarta las mal configuradas', () => {
  const old = normalizePromo({ type: 'percent', value: 20, daysOfWeek: [4], simulatorTypes: ['premium'], active: true }, 'x');
  assert.equal(old.kind, 'percent');
  assert.deepEqual(old.daysOfWeek, [4]);
  assert.deepEqual(old.simulatorTypes, ['premium']);

  assert.equal(normalizePromo({ kind: 'percent', value: 150 }), null);
  assert.equal(normalizePromo({ kind: 'percent', value: 0 }), null);
  assert.equal(normalizePromo({ kind: 'comboRigs', buy: 2, pay: 2 }), null);
  assert.equal(normalizePromo({ kind: 'comboHours', buy: 1, pay: 0 }), null);
  assert.equal(normalizePromo({ kind: 'magia', value: 10 }), null);
  assert.equal(normalizePromo(null), null);

  // Todos los días / los dos tipos = sin filtro; un horario al revés no cuenta.
  const all = promo({ kind: 'percent', value: 10, daysOfWeek: [0, 1, 2, 3, 4, 5, 6], simulatorTypes: ['standard', 'premium'], startTime: '18:00', endTime: '14:00' });
  assert.equal(all.daysOfWeek, null);
  assert.equal(all.simulatorTypes, null);
  assert.equal(all.startTime, null);
});

test('códigos: mayúsculas, sin espacios, 3 a 20 caracteres', () => {
  assert.equal(normalizeCode(' verano 25 '), 'VERANO25');
  assert.equal(normalizeCode('ab'), null);
  assert.equal(normalizeCode('a$b$c'), null);
  assert.equal(promo({ kind: 'percent', value: 10, code: 'vip-10' }).code, 'VIP-10');
  assert.deepEqual(Object.keys(publicPromo(promo({ kind: 'percent', value: 10, code: 'VIP', maxUses: 5 }))).filter((k) => /code|max/i.test(k)), []);
});

test('fechas: días de la semana y rango inclusivo', () => {
  const p = promo({ kind: 'percent', value: 10, daysOfWeek: [4], startDate: '2026-12-01', endDate: '2026-12-10' });
  assert.equal(promoRunsOn(p, THU), true);
  assert.equal(promoRunsOn(p, WED), false);
  assert.equal(promoRunsOn(p, '2026-12-17'), false); // jueves fuera del rango
});


/* ------------------------------ tipos ------------------------------ */

test('percent: jueves Premium 40% solo descuenta las horas Premium', () => {
  const p = promo({ kind: 'percent', value: 40, simulatorTypes: ['premium'] });
  assert.equal(promoSavings(p, units([STD, PREM], 2)), 320); // 40% de 800
  assert.equal(promoSavings(p, units([STD], 2)), 0);
});

test('price: Premium a L 230 la hora (nunca sube el precio)', () => {
  const p = promo({ kind: 'price', value: 230, simulatorTypes: ['premium'] });
  assert.equal(promoSavings(p, units([PREM], 2)), 340); // (400-230)*2
  assert.equal(promoSavings(promo({ kind: 'price', value: 300 }), units([STD])), 0);
});

test('comboRigs 2x1: gratis el más barato de cada pareja, por hora', () => {
  const p = promo({ kind: 'comboRigs', buy: 2, pay: 1 });
  assert.equal(promoSavings(p, units([STD, STD2], 2)), 400);
  assert.equal(promoSavings(p, units([STD, PREM], 1)), 200);
  assert.equal(promoSavings(p, units([STD, STD2, STD3], 1)), 200); // el tercero paga
  assert.equal(promoSavings(p, units([STD], 3)), 0);
});

test('comboHours 4x3: cada 4 horas en un simulador, 1 gratis', () => {
  const p = promo({ kind: 'comboHours', buy: 4, pay: 3 });
  assert.equal(promoSavings(p, units([STD], 4)), 200);
  assert.equal(promoSavings(p, units([STD], 3)), 0);
  assert.equal(promoSavings(p, units([PREM], 8)), 800);
  assert.equal(promoSavings(p, units([STD, PREM], 4)), 600);
});

test('fixed: una vez por reserva, nunca más que el total', () => {
  assert.equal(promoSavings(promo({ kind: 'fixed', value: 50 }), units([STD, STD2], 2)), 50);
  assert.equal(promoSavings(promo({ kind: 'fixed', value: 5000 }), units([STD])), 200);
});

test('happy hour: solo las horas que empiezan dentro del horario', () => {
  const p = promo({ kind: 'percent', value: 50, startTime: '14:00', endTime: '16:00' });
  assert.equal(promoSavings(p, units([STD], 3, '15:00')), 100); // solo la de 15:00
  assert.equal(promoSavings(p, units([STD], 2, '16:00')), 0);
  assert.equal(promoSavings(p, units([STD], 2, '14:30')), 200); // 14:30 y 15:30
});


/* --------------------------- la mejor oferta --------------------------- */

test('martes: 50% de todo; apagable con tuesday=false', () => {
  const p = price({ rigs: [STD, PREM], duration: 2, date: TUE });
  assert.equal(p.total, 600);
  assert.equal(p.tuesdayPromotionApplied, true);
  assert.equal(p.tuesdayDiscount, 600);
  assert.equal(p.beforeTuesdayDiscount, 1200);
  assert.deepEqual(p.appliedDeal, { kind: 'tuesday', promoId: null, name: 'Martes 50%', code: null, savings: 600 });

  assert.equal(price({ rigs: [STD], date: TUE, tuesday: false }).total, 200);
});

test('nunca se suman: martes 50% + promo 40% -> 50%', () => {
  const p = price({ rigs: [STD], duration: 2, date: TUE, promotions: [promo({ kind: 'percent', value: 40 })] });
  assert.equal(p.total, 200);
  assert.equal(p.appliedDeal.kind, 'tuesday');
});

test('gana la promo que más ahorra; empate = la primera', () => {
  const a = promo({ id: 'a', name: 'A', kind: 'percent', value: 25 });
  const b = promo({ id: 'b', name: 'B', kind: 'comboRigs', buy: 2, pay: 1 });
  const two = price({ rigs: [STD, STD2], duration: 1, promotions: [a, b] });
  assert.equal(two.appliedDeal.promoId, 'b');
  assert.equal(two.total, 200);

  const tie = price({ rigs: [STD], duration: 2, promotions: [promo({ id: 'x', kind: 'fixed', value: 100 }), promo({ id: 'y', kind: 'percent', value: 25 })] });
  assert.equal(tie.appliedDeal.promoId, 'x');
});

test('una promo con código solo cuenta con ese código', () => {
  const vip = promo({ id: 'vip', name: 'VIP', kind: 'percent', value: 30, code: 'VIP30' });
  assert.equal(price({ rigs: [STD], promotions: [vip] }).total, 200);
  assert.equal(price({ rigs: [STD], promotions: [vip], code: 'otro' }).total, 200);
  const used = price({ rigs: [STD], promotions: [vip], code: 'vip30' });
  assert.equal(used.total, 140);
  assert.deepEqual(used.appliedDeal, { kind: 'promo', promoId: 'vip', name: 'VIP', code: 'VIP30', savings: 60 });
});

test('membresía vs promo: gana la que más ahorra; si no gana, no gasta horas gratis', () => {
  const promo40 = promo({ kind: 'percent', value: 40 });

  // Zafiro sin horas gratis: 20% < 40% -> promo.
  const promoWins = price({ rigs: [STD], duration: 2, promotions: [promo40], membership: { tier: 'Zafiro', freeHoursLeft: 0 } });
  assert.equal(promoWins.appliedDeal.kind, 'promo');
  assert.equal(promoWins.membershipFreeHours, undefined);

  // Con 2 horas gratis: gratis > 40% -> membresía.
  const memberWins = price({ rigs: [STD], duration: 2, promotions: [promo40], membership: { tier: 'Zafiro', freeHoursLeft: 2 } });
  assert.equal(memberWins.appliedDeal.kind, 'membership');
  assert.equal(memberWins.total, 0);
  assert.equal(memberWins.membershipFreeHours, 2);
  assert.equal(memberWins.membershipTier, 'Zafiro');
  assert.equal(memberWins.beforeMembershipDiscount, 400);

  // Martes vs Gold con 1 hora gratis: 200 gratis + 10% de 200 = 220 > 200 -> membresía.
  const member = price({ rigs: [STD], duration: 2, date: TUE, membership: { tier: 'Gold', freeHoursLeft: 1 } });
  assert.equal(member.appliedDeal.kind, 'membership');

  // Las candidatas, en orden de preferencia para el empate.
  const exact = dealCandidates({ rigs: [STD], duration: 2, date: TUE, time: '15:00', prices: PRICES, membership: { tier: 'Gold', freeHoursLeft: 0 } });
  assert.deepEqual(exact.candidates.map((c) => [c.kind, c.savings]), [['tuesday', 200], ['membership', 40]]);
});

test('sin ofertas: precio normal, appliedDeal null', () => {
  assert.deepEqual(price({ rigs: [STD, PREM], duration: 2 }), { base: 1200, discount: 0, penalty: 0, total: 1200, appliedDeal: null });
});

test('recargo por reservar tarde: después de la oferta, sobre lo que queda', () => {
  const lateBooking = { enabled: true, thresholdMinutes: 60, type: 'percent', value: 10 };
  const late = price({ rigs: [STD], duration: 2, date: TUE, lateBooking, lead: 30 });
  assert.equal(late.discount, 200);
  assert.equal(late.penalty, 20);
  assert.equal(late.total, 220);
  assert.equal(price({ rigs: [STD], duration: 2, date: TUE, lateBooking, lead: 120 }).penalty, 0);
  assert.equal(price({ rigs: [STD], lateBooking: { ...lateBooking, type: 'fixed', value: 50 }, lead: 0 }).total, 250);
});

test('describePromo: el texto que ven el cliente y el panel', () => {
  assert.equal(describePromo(promo({ kind: 'percent', value: 40, daysOfWeek: [4], simulatorTypes: ['premium'] })), '40% de descuento · solo Premium · jueves');
  assert.equal(describePromo(promo({ kind: 'price', value: 230, daysOfWeek: [2, 4] })), 'L 230 la hora · martes y jueves');
  assert.equal(describePromo(promo({ kind: 'comboRigs', buy: 2, pay: 1 })), '2x1: reservá 2 simuladores, pagá 1');
  assert.equal(describePromo(promo({ kind: 'comboHours', buy: 4, pay: 3, startTime: '14:00', endTime: '17:00', endDate: '2026-12-31' })), 'Reservá 4 horas, pagá 3 · de 14:00 a 17:00 · hasta el 31/12/2026');
});
