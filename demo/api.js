/*
 * demo/api.js — the demo's stand-in for /api/*, running in the browser.
 *
 * Prices, promotions, hours and coins use the site's own lib/, so the demo
 * charges what the real site would. The rest follows the real endpoints'
 * answers (api/**); a change to one of those needs the same change here.
 */

import { normalizeCode, normalizePromo, priceBooking, publicPromo } from '../lib/pricing-engine.js';
import { hoursOn } from '../lib/time.js';
import { COINS_NAME, coinsForReservation } from '../lib/coins.js';
import { addDays, nowInHonduras, today, toMinutes, toTime } from './dates.js';
import { RIGS, save, state } from './store.js';

const RATE = 26;
const LIVE = ['pending', 'approved', 'payment_pending'];

const CONFIG = {
    bookingWindowDays: 10, minLeadMinutes: 30, minDurationHours: 1, maxDurationHours: 8, slotMinutes: 30,
    prices: { standard: 200, premium: 400 },
    hours: { 0: ['12:00', '21:00'], 2: ['14:00', '21:00'], 3: ['14:00', '21:00'], 4: ['14:00', '21:00'], 5: ['14:00', '21:00'], 6: ['12:00', '21:00'] },
    closedDates: [`${today().slice(0, 4)}-12-24`],
    lateBooking: { enabled: false, thresholdMinutes: 60, type: 'percent', value: 0 },
    payment: { bankTransfer: true, card: true, paypal: true, bank: 'BANCO DEMO', currency: 'HNL', account: '000-000-000', beneficiary: 'Cuenta de prueba' }
};

const PROMOS = [
    { id: 'demo-gratis', name: 'Reserva gratis (demo)', active: true, kind: 'percent', value: 100, code: 'GRATIS' },
    { id: 'demo-20', name: 'Código demo 20%', active: true, kind: 'percent', value: 20, code: 'DEMO20' }
].map((promo) => normalizePromo(promo));

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

/* ---------- availability ---------- */

/* Other people's bookings: always the same for a given day, hour and rig. */
function takenByOthers(date, hour, rigId) {
    let hash = 2166136261;
    for (const char of `${date}|${Math.floor(hour)}|${rigId}`) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
    return hash % 100 < (hour >= 18 ? 38 : 16);
}

function rigFree(rig, date, start, end, exceptId = null) {
    for (let minute = start; minute < end; minute += 60) {
        if (takenByOthers(date, minute / 60, rig.id)) return false;
    }
    return !state.reservations.some((item) =>
        item.id !== exceptId && item.date === date && LIVE.includes(item.status) &&
        item.rigs.some((own) => own.id === rig.id) &&
        start < toMinutes(item.time) + item.duration * 60 && end > toMinutes(item.time));
}

/* Every start time of a day; [] when closed. */
function startsOn(date, duration, lead) {
    const hours = hoursOn(CONFIG, date);
    if (!hours) return null;
    const now = nowInHonduras();
    const starts = [];
    for (let start = toMinutes(hours[0]); start + duration * 60 <= toMinutes(hours[1]); start += 60) {
        if (date === now.date && start - now.minutes < lead) continue;
        starts.push(start);
    }
    return starts;
}

function assertWhen(date, time, duration) {
    const hours = Number(duration);
    if (!Number.isInteger(hours) || hours < 1 || hours > CONFIG.maxDurationHours) throw fail('Duración inválida.');
    if (date < today() || date > addDays(today(), CONFIG.bookingWindowDays - 1)) throw fail('Esa fecha está fuera de las fechas que se pueden reservar.');
    const starts = startsOn(date, hours, CONFIG.minLeadMinutes);
    if (!starts) throw fail('Ese día estamos cerrados.');
    if (!starts.includes(toMinutes(time))) throw fail('Ese horario ya no se puede reservar. Elegí otro.');
    return hours;
}

function calendar({ duration }) {
    const hours = Math.min(CONFIG.maxDurationHours, Math.max(1, Number(duration) || 1));
    const days = Array.from({ length: CONFIG.bookingWindowDays }, (_, offset) => {
        const date = addDays(today(), offset);
        const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
        const starts = startsOn(date, hours, CONFIG.minLeadMinutes);
        if (!starts) return { date, weekday, status: 'closed', hours: [] };
        const list = starts.map((start) => ({ time: toTime(start), available: RIGS.some((rig) => rigFree(rig, date, start, start + hours * 60)) }));
        if (list.some((hour) => hour.available)) return { date, weekday, status: 'available', hours: list };
        const [open, close] = hoursOn(CONFIG, date).map(toMinutes);
        const reason = hours * 60 > close - open ? 'too_long' : list.length ? 'booked' : 'past';
        return { date, weekday, status: 'full', reason, hours: list };
    });
    return { bookingWindowDays: CONFIG.bookingWindowDays, slotMinutes: CONFIG.slotMinutes, duration: hours, days };
}

function availability({ date, time, duration }) {
    const hours = assertWhen(date, time, duration);
    const start = toMinutes(time);
    return { rigs: RIGS.map((rig) => ({ ...rig, available: rigFree(rig, date, start, start + hours * 60) })) };
}

function config({ code }) {
    const body = { config: CONFIG, rigs: RIGS, promotions: PROMOS.filter((promo) => !promo.code).map(publicPromo) };
    if (code) {
        const promo = PROMOS.find((item) => item.code === normalizeCode(code));
        if (promo) body.codePromo = { ...publicPromo(promo), code: promo.code };
        else body.codeError = 'Ese código no existe o ya no está activo.';
    }
    return body;
}

/* ---------- bookings ---------- */

function me() {
    if (!state.current) throw fail('Tenés que iniciar sesión.', 401);
    return state.current;
}

function book(body, payment, status) {
    const uid = me();
    const profile = state.docs[`users/${uid}`] || {};
    if (!profile.name) throw fail('Tu cuenta no tiene un nombre registrado.');
    if (!(profile.phone || profile.phoneNumber)) throw fail('Tu cuenta no tiene un número de teléfono registrado.');

    const duration = assertWhen(body.date, body.time, body.duration);
    const rigs = RIGS.filter((rig) => (body.rigIds || []).includes(rig.id));
    if (!rigs.length) throw fail('Seleccioná al menos un simulador válido.');
    const start = toMinutes(body.time);
    if (!rigs.every((rig) => rigFree(rig, body.date, start, start + duration * 60))) {
        throw fail('Uno de esos simuladores acaba de ser reservado. Elegí otro.', 409);
    }

    const pricing = priceBooking({
        rigs, duration, date: body.date, time: body.time, prices: CONFIG.prices,
        promotions: PROMOS, code: body.promoCode, tuesday: CONFIG.tuesdayPromotion !== false
    });
    if (pricing.total > 0 && payment === 'efectivo') throw fail('El pago en efectivo es solo para miembros.');
    if (!(pricing.total > 0) && payment !== 'efectivo') throw fail('Esta reserva no tiene costo: elegí EFECTIVO para confirmarla.');

    const id = `r${Date.now().toString(36)}`;
    const reservation = {
        id, uid, code: `IN-DEMO-${id.slice(-4).toUpperCase()}`, status, pricing, duration,
        date: body.date, time: body.time,
        rigs: rigs.map(({ id: rigId, name, type }) => ({ id: rigId, name, type })),
        payment: payment === 'paypal' ? { method: 'paypal', totalHNL: pricing.total } : payment,
        ...(status === 'payment_pending' && { paymentPendingExpiresAt: Date.now() + 15 * 60_000 }),
        customer: { name: profile.name, email: profile.email, phoneNumber: profile.phone || profile.phoneNumber },
        createdAt: new Date().toISOString()
    };
    state.reservations.unshift(reservation);
    save();
    return reservation;
}

function create(body) {
    if (!['transferencia', 'efectivo'].includes(body.payment)) throw fail('Método de pago inválido.');
    const item = book(body, body.payment, 'pending');
    return { ok: true, id: item.id, code: item.code, status: item.status, pricing: item.pricing };
}

const mine = (id) => {
    const uid = me();
    const item = state.reservations.find((reservation) => reservation.id === id && reservation.uid === uid);
    if (!item) throw fail('No encontramos esa reserva.', 404);
    return item;
};

/* ---------- card (nothing is charged) ---------- */

function paypalCreate(body) {
    const item = book(body, 'paypal', 'payment_pending');
    return {
        orderID: `DEMO-${item.id}`, reservationId: item.id, code: item.code, totalHNL: item.pricing.total,
        amountUSD: (item.pricing.total / RATE).toFixed(2), currency: 'USD', exchangeRate: RATE
    };
}

function paypalCapture({ reservationId, orderID }) {
    const item = mine(reservationId);
    item.status = 'approved';
    item.payment = { ...item.payment, paidAt: Date.now() };
    save();
    return {
        ok: true, status: 'approved', code: item.code, captureId: `${orderID}-C`, totalHNL: item.pricing.total,
        amountUSD: (item.pricing.total / RATE).toFixed(2), currency: 'USD', date: item.date, time: item.time, duration: item.duration
    };
}

function paypalCancel({ reservationId }) {
    const item = mine(reservationId);
    if (item.status === 'payment_pending') item.status = 'cancelled';
    save();
    return { ok: true, status: item.status };
}

/* ---------- change requests ---------- */

function roomToMove(item, date, start) {
    const end = start + item.duration * 60;
    const free = RIGS.filter((rig) => rigFree(rig, date, start, end, item.id));
    return ['standard', 'premium'].every((type) =>
        free.filter((rig) => rig.type === type).length >= item.rigs.filter((rig) => rig.type === type).length);
}

function changeDays({ reservationId }) {
    const item = mine(reservationId);
    return {
        days: Array.from({ length: CONFIG.bookingWindowDays }, (_, offset) => {
            const date = addDays(today(), offset);
            const starts = startsOn(date, item.duration, 1);
            if (!starts) return { date, times: [], closed: true };
            const times = starts.map((start) => [start, toTime(start)])
                .filter(([start, time]) => !(date === item.date && time === item.time) && roomToMove(item, date, start))
                .map(([, time]) => time);
            return { date, times, closed: false };
        })
    };
}

function changeRequest(body) {
    const item = mine(body.reservationId);
    if (item.changeRequest?.status === 'pending') throw fail('Ya tenés una solicitud en revisión para esta reserva.', 409);
    const requested = body.type === 'reschedule' ? { date: body.date, time: body.time } : null;
    if (requested && !roomToMove(item, requested.date, toMinutes(requested.time))) {
        throw fail('Ese horario ya no está libre. Elegí otro.', 409);
    }
    item.changeRequest = { id: `c${Date.now()}`, type: body.type, status: 'pending', requested, adminNote: null };
    save();
    return { request: { id: item.changeRequest.id, type: body.type, requested, status: 'pending' } };
}

/* What the panel would do, for the demo bar: approve everything waiting. */
export function approveAll() {
    const waiting = state.reservations.filter((item) => item.status === 'pending' || item.changeRequest?.status === 'pending');
    waiting.forEach((item) => {
        if (item.changeRequest?.status === 'pending') {
            item.changeRequest.status = 'approved';
            if (item.changeRequest.type === 'cancel') item.status = 'cancelled';
            else Object.assign(item, item.changeRequest.requested);
        }
        if (item.status === 'pending') item.status = 'approved';
    });
    save();
    return waiting.length;
}

/* ---------- standings, events, coins ---------- */

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const TRACKS = ['Interlagos', 'Monza', 'Silverstone'];
const DRIVERS = [
    ['Piloto Uno', 'M', 71234], ['Piloto Dos', 'F', 71890], ['Cliente Demo', 'M', 72105], ['Piloto Tres (S)', 'M', 70980],
    ['Piloto Cuatro', 'F', 73412], ['Piloto Cinco', 'M', 74020], ['Piloto Seis', 'M', 75377], ['Piloto Siete', 'F', null]
];

function standingsTab(back) {
    const [year, month] = today().split('-').map(Number);
    const index = (month - 1 - back + 12) % 12;
    const drivers = DRIVERS.map(([name, gender, base], rowOrder) => {
        const ms = base && base + back * 640 + (rowOrder * back * 137) % 900;
        const timeStr = ms ? `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}` : null;
        return { name, gender, team: /\(s\)/i.test(name), timeStr, ms, rowOrder };
    });
    return { title: `Demo ${MONTHS[index]}`, monthNumber: index + 1, month: MONTHS[index], year: index + 1 > month ? year - 1 : year, circuito: TRACKS[back], auto: null, drivers };
}

function standings({ scope }) {
    if (scope !== 'all') return standingsTab(0);
    const tabs = TRACKS.map((_, back) => standingsTab(back));
    return { currentMonth: tabs[0].monthNumber, currentYear: tabs[0].year, tabs };
}

const events = () => ({
    events: [
        { id: 'demo-1', name: 'Copa Demo', date: addDays(today(), 6), time: '19:00', track: 'Interlagos', category: 'F1 2025', status: 'Inscripción abierta', url: null },
        { id: 'demo-2', name: 'Noche de Resistencia', date: addDays(today(), 20), time: '18:00', track: 'Monza', category: 'GT3', status: 'Próximamente', url: null }
    ]
});

function coins() {
    const uid = me();
    const history = state.reservations
        .filter((item) => item.uid === uid && item.status === 'approved' && item.date < today())
        .map((item) => ({ type: 'earn', coins: coinsForReservation(item, null), reservationCode: item.code, date: item.date, createdAt: item.createdAt }));
    const balance = history.reduce((sum, move) => sum + move.coins, 0);
    return { name: COINS_NAME, lempirasPerCoin: 10, balance, earned: balance, reversed: 0, history };
}

/* ---------- router ---------- */

const ROUTES = {
    'GET /api/reservations/calendar': calendar,
    'GET /api/reservations/availability': availability,
    'GET /api/reservations/config': config,
    'GET /api/reservations/mine': () => { const uid = me(); return { reservations: state.reservations.filter((item) => item.uid === uid) }; },
    'POST /api/reservations/create': create,
    'GET /api/reservations/change-request': changeDays,
    'POST /api/reservations/change-request': changeRequest,
    'GET /api/paypal/client-config': () => ({ clientId: 'demo', currency: 'USD', environment: 'demo', hnlPerUsd: RATE }),
    'POST /api/paypal/create-order': paypalCreate,
    'POST /api/paypal/capture-order': paypalCapture,
    'POST /api/paypal/cancel-order': paypalCancel,
    'GET /api/subscription/status': () => ({ active: false, status: 'NONE', manual: false, subscriptionId: null, nextBillingTime: null, paidThrough: null, tier: null, period: null, freeHoursUsed: null }),
    'GET /api/subscription/plans': () => ({ plans: [] }),
    'GET /api/standings': standings,
    'GET /api/events': events,
    'GET /api/coins': coins
};

export function handle(method, url, body) {
    const route = ROUTES[`${method} ${url.pathname}`];
    if (!route) throw fail('Esto no está en la demo.', 404);
    return route(method === 'GET' ? Object.fromEntries(url.searchParams) : body || {});
}
