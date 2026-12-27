// Beneficios de membresía: reglas de precio (lib/membership-perks.js), conteo
// de horas gratis (api/_lib/member-pricing.js) y el endpoint real de reserva
// (api/reservations/create.js) contra el Firestore falso, con PayPal simulado.
//
// Un solo mock de firebase-admin para todo el archivo (ver el comentario en
// tests/lockdown-enforcement.test.mjs sobre por qué).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { createFakeFirestore, createFakeReqRes, mockFirebaseAdmin } from './helpers/fake-firestore.mjs';
import {
  MEMBERSHIP_PERKS,
  applyMembershipPerks,
  freeHoursUsed,
  perkLines,
  perksFor
} from '../lib/membership-perks.js';

process.env.PAYPAL_CLIENT_ID = 'client';
process.env.PAYPAL_CLIENT_SECRET = 'secret';
process.env.PAYPAL_MEMBERSHIP_PLAN_ID = 'P-GOLDMENSUAL000000000000,P-ZAFIROMENSUAL0000000000';

const PRICES = { standard: 200, premium: 400 };
const STD = { id: 'std-1', type: 'standard' };
const PREM = { id: 'prem-1', type: 'premium' };

// Precio sin ofertas ni recargo.
const plain = (rigs, hours) => {
  const base = rigs.reduce((sum, rig) => sum + PRICES[rig.type] * hours, 0);
  return { base, discount: 0, penalty: 0, total: base };
};


/* ------------------------- tabla de beneficios ------------------------- */

test('la tabla de beneficios es la de la hoja', () => {
  assert.deepEqual(
    Object.fromEntries(Object.entries(MEMBERSHIP_PERKS).map(([tier, p]) => [tier, [p.discountPercent, p.pointsMultiplier, p.freeHoursPerMonth, p.premium]])),
    { Gold: [10, 1.5, 4, false], Platino: [15, 1.75, 12, true], Zafiro: [20, 2, 20, true] }
  );
  assert.deepEqual(MEMBERSHIP_PERKS.Gold.kit, { termo: true, camiseta: true, guantes: false });
  assert.deepEqual(MEMBERSHIP_PERKS.Platino.kit, { termo: true, camiseta: true, guantes: false });
  assert.deepEqual(MEMBERSHIP_PERKS.Zafiro.kit, { termo: true, camiseta: true, guantes: true });
  assert.ok(Object.values(MEMBERSHIP_PERKS).every((p) => p.payAtVenue));
  assert.equal(perksFor('Nula'), null);
  assert.equal(perksFor('__proto__'), null);
});

test('perkLines: lo que ve el cliente', () => {
  assert.deepEqual(perkLines('Gold'), [
    '10% de descuento en reservas (solo simuladores Standard)',
    '4 horas gratis al mes en simuladores Standard',
    'Puntos x1.5',
    'Kit: Termo, Camiseta',
    'Pago con Efectivo'
  ]);
  assert.match(perkLines('Zafiro').join('|'), /20% de descuento en reservas\|20 horas gratis al mes\|Puntos x2\|Kit: Termo, Camiseta, Guantes/);
  assert.deepEqual(perkLines('Nula'), []);
});


/* ----------------------------- precio ---------------------------------- */

test('sin horas gratis: solo el % de descuento', () => {
  const p = applyMembershipPerks(plain([STD], 2), { tier: 'Platino', rigs: [STD], duration: 2, prices: PRICES, freeHoursLeft: 0 });
  assert.equal(p.total, 340); // 400 - 15%
  assert.equal(p.membershipDiscount, 60);
  assert.equal(p.membershipFreeHours, 0);
  assert.equal(p.beforeMembershipDiscount, 400);
  assert.equal(p.membershipApplied, true);
});

test('Gold no aplica en Premium (ni descuento ni horas gratis)', () => {
  const premiumOnly = applyMembershipPerks(plain([PREM], 2), { tier: 'Gold', rigs: [PREM], duration: 2, prices: PRICES, freeHoursLeft: 4 });
  assert.equal(premiumOnly.membershipApplied, false);
  assert.equal(premiumOnly.total, 800);

  const mixed = applyMembershipPerks(plain([STD, PREM], 1), { tier: 'Gold', rigs: [STD, PREM], duration: 1, prices: PRICES, freeHoursLeft: 0 });
  assert.equal(mixed.total, 580); // 10% solo de los 200 del Standard

  const zafiro = applyMembershipPerks(plain([PREM], 1), { tier: 'Zafiro', rigs: [PREM], duration: 1, prices: PRICES, freeHoursLeft: 0 });
  assert.equal(zafiro.total, 320);
});

test('horas gratis: se usan primero en las horas mas caras, y el resto lleva descuento', () => {
  const rigs = [STD, PREM];
  const p = applyMembershipPerks(plain(rigs, 2), { tier: 'Zafiro', rigs, duration: 2, prices: PRICES, freeHoursLeft: 3 });
  // 4 horas-simulador: 400, 400, 200, 200 -> gratis 400+400+200, queda 200 con 20%.
  assert.equal(p.membershipFreeHours, 3);
  assert.equal(p.membershipFreeValue, 1000);
  assert.equal(p.membershipDiscount, 40);
  assert.equal(p.total, 160);
});

test('horas gratis: nunca mas de las que tiene la reserva; total 0 si cubren todo', () => {
  const p = applyMembershipPerks(plain([STD], 2), { tier: 'Gold', rigs: [STD], duration: 2, prices: PRICES, freeHoursLeft: 4 });
  assert.equal(p.membershipFreeHours, 2);
  assert.equal(p.total, 0);
});

test('con otras promociones nunca baja de 0, y el recargo por reservar tarde se cobra igual', () => {
  const promo = { base: 400, discount: 300, penalty: 50, total: 150 };
  const p = applyMembershipPerks(promo, { tier: 'Zafiro', rigs: [STD], duration: 2, prices: PRICES, freeHoursLeft: 2 });
  assert.equal(p.total, 50);
  assert.ok(p.membershipFreeValue + p.membershipDiscount <= 100);
});

test('freeHoursUsed: solo ese mes y solo reservas vivas', () => {
  const r = (id, date, status, hours) => ({ id, date, status, pricing: { membershipFreeHours: hours } });
  const list = [
    r('a', '2026-12-03', 'approved', 2),
    r('b', '2026-12-20', 'pending', 1),
    r('c', '2026-12-21', 'cancelled', 3),
    r('d', '2026-12-22', 'rejected', 3),
    r('e', '2027-01-02', 'approved', 4),
    r('f', '2026-12-23', 'payment_pending', 1)
  ];
  assert.equal(freeHoursUsed(list, '2026-12'), 4);
  assert.equal(freeHoursUsed(list, '2027-01'), 4);
  assert.equal(freeHoursUsed(list, '2026-12', { exceptId: 'a' }), 2);
});


/* ------------------------ endpoint de reserva ------------------------ */

const PLANS = {
  'P-GOLDMENSUAL000000000000': { id: 'P-GOLDMENSUAL000000000000', name: 'Plan Gold', status: 'ACTIVE', billing_cycles: [{ tenure_type: 'REGULAR', frequency: { interval_unit: 'MONTH', interval_count: 1 }, pricing_scheme: { fixed_price: { value: '40.00', currency_code: 'USD' } } }] }
};

globalThis.fetch = async (url) => {
  const { pathname } = new URL(url);
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  if (pathname === '/v1/oauth2/token') return reply(200, { access_token: 'token' });
  const match = pathname.match(/^\/v1\/billing\/plans\/([^/]+)$/);
  if (match) return PLANS[match[1]] ? reply(200, PLANS[match[1]]) : reply(404, {});
  throw new Error(`Unexpected call ${pathname}`);
};

// Un miercoles dentro de la ventana de reservas (abierto 14:00-21:00, no martes).
function nextWeekday(weekday) {
  for (let i = 1; i <= 8; i += 1) {
    const dt = new Date();
    dt.setUTCDate(dt.getUTCDate() + i);
    const iso = dt.toISOString().slice(0, 10);
    const [y, m, d] = iso.split('-').map(Number);
    if (new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay() === weekday) return iso;
  }
  throw new Error('sin fecha');
}
const WEDNESDAY = nextWeekday(3);
const TUESDAY = nextWeekday(2);
const FAR = new Date(Date.now() + 30 * 86400000).toISOString();

const fake = createFakeFirestore({
  users: [
    { id: 'uid-gold', name: 'Ana Paz', email: 'ana@example.com', phone: '9999-8888' },
    { id: 'uid-free', name: 'Beto Cruz', email: 'beto@example.com', phone: '9999-7777' },
    // Segundo miembro Gold: el endpoint limita a 5 reservas por minuto por usuario.
    { id: 'uid-gold2', name: 'Carla Paz', email: 'carla@example.com', phone: '9999-6666' },
    { id: 'uid-manual', name: 'Dani Cruz', email: 'dani@example.com', phone: '9999-5555' },
    { id: 'uid-solo-nombre', name: 'Ana', email: 'solo@example.com', phone: '9999-0001' },
    { id: 'uid-expired', name: 'Eva Paz', email: 'eva@example.com', phone: '9999-4444' },
    { id: 'uid-promo', name: 'Fer Paz', email: 'fer@example.com', phone: '9999-3333' },
    { id: 'uid-promo2', name: 'Gabi Paz', email: 'gabi@example.com', phone: '9999-2222' },
    { id: 'uid-promo3', name: 'Hugo Paz', email: 'hugo@example.com', phone: '9999-1111' },
    { id: 'uid-promo4', name: 'Iris Paz', email: 'iris@example.com', phone: '9999-0000' }
  ],
  memberships: [
    { id: 'uid-gold', status: 'ACTIVE', planId: 'P-GOLDMENSUAL000000000000', subscriptionId: 'I-GOLD', nextBillingTime: FAR },
    { id: 'uid-gold2', status: 'ACTIVE', planId: 'P-GOLDMENSUAL000000000000', subscriptionId: 'I-GOLD2', nextBillingTime: FAR },
    // Dada a mano en el panel (sin PayPal).
    { id: 'uid-manual', source: 'manual', tier: 'Platino', status: 'ACTIVE', paidThrough: FAR, grantedBy: 'admin' },
    { id: 'uid-expired', source: 'manual', tier: 'Zafiro', status: 'ACTIVE', paidThrough: new Date(Date.now() - 1000).toISOString() }
  ],
  rigs: [
    { id: 'std-1', name: 'Standard 1', type: 'standard', active: true, maintenance: false, order: 1 },
    { id: 'std-2', name: 'Standard 2', type: 'standard', active: true, maintenance: false, order: 2 },
    { id: 'prem-1', name: 'Premium 1', type: 'premium', active: true, maintenance: false, order: 3 }
  ],
  reservations: [],
  reservationLocks: [],
  promotions: [],
  availabilityLockdowns: []
});

mock.module('../api/_lib/firebase-admin.js', mockFirebaseAdmin(fake, {
  // Comprobante de transferencia ya subido (para reservar sin membresía).
  adminStorage: {
    bucket: () => ({
      file: () => ({
        exists: async () => [true],
        getMetadata: async () => [{ size: 1000, contentType: 'image/png' }]
      })
    })
  },
  adminAuth: {
    async verifyIdToken(token) {
      if (!token.startsWith('uid-')) throw new Error('bad token');
      return { uid: token, email: `${token}@example.com` };
    }
  }
}));

const { default: createHandler } = await import('../api/reservations/create.js');
const { default: statusHandler } = await import('../api/subscription/status.js');
const { stillHoldsFreeHours } = await import('../api/_lib/member-pricing.js');
const { __clearCacheForTests } = await import('../api/_lib/reservations.js');

test.beforeEach(() => __clearCacheForTests());

async function book(uid, body) {
  const { req, res } = createFakeReqRes({
    method: 'POST',
    headers: { authorization: `Bearer ${uid}` },
    body: { payment: 'efectivo', duration: 1, ...body }
  });
  await createHandler(req, res);
  return { status: res.statusCode, body: JSON.parse(res.body) };
}

const latest = () => fake.list('reservations').at(-1);

test('reserva real: Gold usa 4 horas gratis al mes y despues paga con 10%', async () => {
  fake.setDocs('reservations', []);
  fake.setDocs('reservationLocks', []);

  const first = await book('uid-gold', { date: WEDNESDAY, time: '15:00', duration: 3, rigIds: ['std-1'] });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(latest().pricing.membershipFreeHours, 3);
  assert.equal(latest().pricing.total, 0);

  // Queda 1 hora gratis: 2 horas -> 1 gratis + 1 con 10% = 180.
  const second = await book('uid-gold', { date: WEDNESDAY, time: '15:00', duration: 2, rigIds: ['std-2'] });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(latest().pricing.membershipFreeHours, 1);
  assert.equal(latest().pricing.total, 180);

  // Sin horas gratis: solo 10%.
  const third = await book('uid-gold', { date: WEDNESDAY, time: '19:00', duration: 1, rigIds: ['std-1'] });
  assert.equal(third.status, 201, JSON.stringify(third.body));
  assert.equal(latest().pricing.membershipFreeHours, 0);
  assert.equal(latest().pricing.total, 180);

  // Premium con Gold: precio normal.
  const premium = await book('uid-gold', { date: WEDNESDAY, time: '15:00', duration: 1, rigIds: ['prem-1'] });
  assert.equal(premium.status, 201, JSON.stringify(premium.body));
  assert.equal(latest().pricing.total, 400);
  assert.equal(latest().pricing.membershipApplied, undefined);

  // El perfil/reservas ven las horas usadas del mes.
  const { req, res } = createFakeReqRes({ headers: { authorization: 'Bearer uid-gold' } });
  await statusHandler(req, res);
  const status = JSON.parse(res.body);
  assert.equal(status.tier, 'Gold');
  assert.deepEqual(status.freeHoursUsed, { [WEDNESDAY.slice(0, 7)]: 4 });
});

test('reserva real: cancelar una reserva devuelve sus horas gratis', async () => {
  const withFree = fake.list('reservations').find((r) => r.pricing?.membershipFreeHours === 3);
  fake.setDocs('reservations', fake.list('reservations').map((r) => (r.id === withFree.id ? { ...r, status: 'cancelled' } : r)));
  fake.setDocs('reservationLocks', []);

  const again = await book('uid-gold', { date: WEDNESDAY, time: '17:00', duration: 2, rigIds: ['std-2'] });
  assert.equal(again.status, 201, JSON.stringify(again.body));
  assert.equal(latest().pricing.membershipFreeHours, 2);
  assert.equal(latest().pricing.total, 0);
});

test('reserva real: con total 0 por horas gratis solo se puede elegir EFECTIVO', async () => {
  fake.setDocs('reservations', []);
  fake.setDocs('reservationLocks', []);
  const transfer = await book('uid-gold2', { date: WEDNESDAY, time: '15:00', duration: 1, rigIds: ['std-1'], payment: 'transferencia', proofPath: 'reservation-proofs/uid-gold2/x.png' });
  assert.equal(transfer.status, 400);
  assert.match(transfer.body.error, /EFECTIVO/);
});

test('reserva real: martes, gana el 50% cuando la membresia ahorra menos (y no gasta horas)', async () => {
  fake.setDocs('reservations', [
    { id: 'used', uid: 'uid-gold2', date: TUESDAY, status: 'approved', pricing: { membershipFreeHours: 4 } }
  ]);
  fake.setDocs('reservationLocks', []);
  const res = await book('uid-gold2', { date: TUESDAY, time: '15:00', duration: 2, rigIds: ['std-1'] });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(latest().pricing.tuesdayPromotionApplied, true);
  assert.equal(latest().pricing.total, 200);
  assert.equal(latest().pricing.membershipFreeHours, undefined);
});

test('reserva real: sin membresia no cambia nada', async () => {
  fake.setDocs('reservations', []);
  fake.setDocs('reservationLocks', []);
  const res = await book('uid-free', { date: WEDNESDAY, time: '15:00', duration: 2, rigIds: ['std-1'], payment: 'efectivo' });
  assert.equal(res.status, 403); // efectivo solo con membresia (como antes)
  assert.equal(fake.list('reservations').length, 0);
});

test('reserva real: una cuenta sin apellido no puede reservar', async () => {
  const before = fake.list('reservations').length;
  const res = await book('uid-solo-nombre', { date: WEDNESDAY, time: '15:00', duration: 1, rigIds: ['std-1'] });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /apellido/);
  assert.equal(fake.list('reservations').length, before);
});

test('un pago PayPal sin terminar no retiene horas si vencio o si se reintenta el mismo horario', () => {
  const pending = { status: 'payment_pending', date: WEDNESDAY, time: '15:00', duration: 2, rigs: [{ id: 'std-1' }], paymentPendingExpiresAt: new Date(Date.now() + 600000).toISOString() };
  const sameSlot = { date: WEDNESDAY, time: '16:00', duration: 1, rigIds: ['std-1'] };
  const otherRig = { date: WEDNESDAY, time: '16:00', duration: 1, rigIds: ['std-2'] };

  assert.equal(stillHoldsFreeHours(pending, sameSlot), false);
  assert.equal(stillHoldsFreeHours(pending, otherRig), true);
  assert.equal(stillHoldsFreeHours({ ...pending, paymentPendingExpiresAt: new Date(Date.now() - 1000).toISOString() }, otherRig), false);
  assert.equal(stillHoldsFreeHours({ ...pending, status: 'approved' }, sameSlot), true);
});


/* -------------------- membresía dada en el panel -------------------- */

test('reserva real: una membresía dada en el panel da sus beneficios hasta que vence', async () => {
  fake.setDocs('reservations', []);
  fake.setDocs('reservationLocks', []);

  const manual = await book('uid-manual', { date: WEDNESDAY, time: '15:00', duration: 2, rigIds: ['prem-1'] });
  assert.equal(manual.status, 201, JSON.stringify(manual.body));
  assert.equal(latest().pricing.membershipTier, 'Platino');
  assert.equal(latest().pricing.membershipFreeHours, 2);
  assert.equal(latest().pricing.total, 0);
  assert.equal(latest().membership.source, 'manual');

  const { req, res } = createFakeReqRes({ headers: { authorization: 'Bearer uid-manual' } });
  await statusHandler(req, res);
  const status = JSON.parse(res.body);
  assert.equal(status.active, true);
  assert.equal(status.manual, true);
  assert.equal(status.tier, 'Platino');
  assert.equal(status.nextBillingTime, null);

  // Vencida: ni efectivo ni beneficios.
  const expired = await book('uid-expired', { date: WEDNESDAY, time: '15:00', duration: 1, rigIds: ['std-1'] });
  assert.equal(expired.status, 403);
});


/* --------------------------- promociones --------------------------- */

// Cada reserva con su propio comprobante, como en la página.
let proofNumber = 0;
const transfer = (uid) => ({ payment: 'transferencia', proofPath: `reservation-proofs/${uid}/${proofNumber += 1}.png` });

test('reserva real: una promoción del día se cobra sola y queda registrada', async () => {
  fake.setDocs('reservations', []);
  fake.setDocs('reservationLocks', []);
  fake.setDocs('promotions', [
    { id: 'combo', name: '2x1', active: true, kind: 'comboRigs', buy: 2, pay: 1 },
    { id: 'apagada', name: 'Apagada', active: false, kind: 'percent', value: 90 },
    // Formato viejo del panel: se lee igual.
    { id: 'legacy', name: 'Vieja 10%', active: true, discountType: 'percentage', discountValue: '10' }
  ]);

  const res = await book('uid-promo3', { date: WEDNESDAY, time: '15:00', duration: 1, rigIds: ['std-1', 'std-2'], ...transfer('uid-promo3') });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(latest().pricing.total, 200);
  assert.deepEqual(latest().pricing.appliedDeal, { kind: 'promo', promoId: 'combo', name: '2x1', code: null, savings: 200 });
  assert.deepEqual(latest().promotionIds, ['combo']);
});

test('reserva real: código promocional con límite total y por cliente', async () => {
  fake.setDocs('reservations', []);
  fake.setDocs('reservationLocks', []);
  fake.setDocs('promotions', [
    { id: 'vip', name: 'VIP', active: true, kind: 'percent', value: 30, code: 'VIP30', maxUses: 2, maxUsesPerCustomer: 1 }
  ]);

  // Sin código: precio normal.
  const plainBooking = await book('uid-promo', { date: WEDNESDAY, time: '15:00', duration: 1, rigIds: ['std-1'], ...transfer('uid-promo') });
  assert.equal(plainBooking.status, 201, JSON.stringify(plainBooking.body));
  assert.equal(latest().pricing.total, 200);

  const wrong = await book('uid-promo', { date: WEDNESDAY, time: '16:00', duration: 1, rigIds: ['std-1'], promoCode: 'NOPE', ...transfer('uid-promo') });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /código/);

  const first = await book('uid-promo', { date: WEDNESDAY, time: '16:00', duration: 1, rigIds: ['std-1'], promoCode: 'vip30', ...transfer('uid-promo') });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(latest().pricing.total, 140);
  assert.equal(latest().pricing.appliedDeal.code, 'VIP30');

  // Una vez por cliente.
  const again = await book('uid-promo', { date: WEDNESDAY, time: '17:00', duration: 1, rigIds: ['std-1'], promoCode: 'VIP30', ...transfer('uid-promo') });
  assert.equal(again.status, 409);

  // Otro cliente: el segundo y último uso.
  const second = await book('uid-promo2', { date: WEDNESDAY, time: '17:00', duration: 1, rigIds: ['std-2'], promoCode: 'VIP30', ...transfer('uid-promo2') });
  assert.equal(second.status, 201, JSON.stringify(second.body));

  // Agotado... hasta que se cancela una reserva que lo usaba.
  const third = await book('uid-promo4', { date: WEDNESDAY, time: '18:00', duration: 1, rigIds: ['std-2'], promoCode: 'VIP30', ...transfer('uid-promo4') });
  assert.equal(third.status, 409);
  fake.setDocs('reservations', fake.list('reservations').map((r) => (r.uid === 'uid-promo2' ? { ...r, status: 'cancelled' } : r)));
  const fourth = await book('uid-promo4', { date: WEDNESDAY, time: '19:00', duration: 1, rigIds: ['std-2'], promoCode: 'VIP30', ...transfer('uid-promo4') });
  assert.equal(fourth.status, 201, JSON.stringify(fourth.body));

  fake.setDocs('promotions', []);
});
