/*
 * lib/pricing-engine.js
 *
 * El precio de una reserva. Lo usan el servidor (que es el que cobra), la
 * página de reservas (vista previa) y el panel admin (rama admin, copia
 * idéntica en js/pricing-engine.js): los tres calculan igual.
 *
 * REGLA: una sola oferta por reserva, la que más le ahorra al cliente.
 * Nunca se suman. Las candidatas:
 *   - Martes 50% (regla fija; settings/reservations.tuesdayPromotion = false
 *     la apaga).
 *   - Cada promoción activa de la colección `promotions` que aplique ese día,
 *     a esa hora y a esos simuladores. Las que tienen código solo cuentan si
 *     el cliente escribió ese código.
 *   - La membresía (descuento + horas gratis, lib/membership-perks.js).
 * Empate: gana la que aparece antes en ese orden (así no se gastan horas
 * gratis ni usos de un código sin necesidad).
 *
 * Tipos de promoción (`kind`):
 *   percent     value% de descuento en las horas que aplican.
 *   price       cada hora que aplica cuesta `value` (si es menos que el normal).
 *   fixed       L value de descuento a la reserva (una vez).
 *   comboRigs   reservás `buy` simuladores a la misma hora, pagás `pay`
 *               (2x1: buy 2, pay 1). Gratis los más baratos de cada grupo.
 *   comboHours  reservás `buy` horas en un simulador, pagás `pay`
 *               (4x3: buy 4, pay 3).
 * Filtros opcionales: daysOfWeek (0 domingo … 6 sábado), startDate/endDate
 * (YYYY-MM-DD, inclusive), startTime/endTime (HH:MM: solo las horas que
 * EMPIEZAN dentro de ese horario, "happy hour"), simulatorTypes
 * ('standard' | 'premium'), code, maxUses, maxUsesPerCustomer.
 *
 * Formatos viejos que también se leen (normalizePromo):
 *   - el del servidor: { type: 'percent'|'fixed', value, daysOfWeek, simulatorTypes }
 *   - el del panel viejo (p. ej. promotions/martes-50):
 *     { dayOfWeek: "2", appliesTo: [...], discountType: 'percentage'|'fixed', discountValue: "50" }
 *
 * El recargo por reservar tarde (config.lateBooking) se suma después de la
 * oferta, sobre lo que queda.
 */

import { applyMembershipPerks, perksFor } from './membership-perks.js';

export const PROMO_KINDS = Object.freeze(['percent', 'price', 'fixed', 'comboRigs', 'comboHours']);
export const SIMULATOR_TYPES = Object.freeze(['standard', 'premium']);
export const TUESDAY_PERCENT = 50;
export const DAY_NAMES = Object.freeze(['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const round2 = (value) => Math.round(value * 100) / 100;

export function minutesOf(time) {
    const [h, m] = String(time).split(':').map(Number);
    return h * 60 + m;
}

export function weekdayOf(date) {
    const [y, m, d] = String(date).split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
}

export function normalizeCode(code) {
    const value = String(code ?? '').trim().toUpperCase().replace(/\s+/g, '');
    return /^[A-Z0-9_-]{3,20}$/.test(value) ? value : null;
}

const KIND_ALIASES = { percent: 'percent', percentage: 'percent', fixed: 'fixed', price: 'price', comboRigs: 'comboRigs', comboHours: 'comboHours' };

function positiveInt(value) {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : null;
}

/*
 * Cualquier formato -> { id, name, active, kind, value, buy, pay, daysOfWeek,
 * startDate, endDate, startTime, endTime, simulatorTypes, code, maxUses,
 * maxUsesPerCustomer }. null si no se puede usar (mal configurada).
 * daysOfWeek / simulatorTypes en null = todos.
 */
export function normalizePromo(raw, id = raw?.id) {
    if (!raw || typeof raw !== 'object') return null;

    const kind = KIND_ALIASES[raw.kind] || KIND_ALIASES[raw.type] || KIND_ALIASES[raw.discountType] || null;
    if (!kind) return null;

    const value = Number(raw.value ?? raw.discountValue);
    const buy = positiveInt(raw.buy);
    const pay = positiveInt(raw.pay);

    if (kind === 'percent' && !(value > 0 && value <= 100)) return null;
    if (kind === 'price' && !(Number.isFinite(value) && value >= 0)) return null;
    if (kind === 'fixed' && !(value > 0)) return null;
    if ((kind === 'comboRigs' || kind === 'comboHours') && !(buy >= 2 && pay >= 1 && pay < buy)) return null;

    const rawDays = Array.isArray(raw.daysOfWeek)
        ? raw.daysOfWeek
        : raw.dayOfWeek !== undefined && raw.dayOfWeek !== null && raw.dayOfWeek !== ''
            ? [raw.dayOfWeek]
            : [];
    const days = [...new Set(rawDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();

    const rawTypes = Array.isArray(raw.simulatorTypes) ? raw.simulatorTypes : Array.isArray(raw.appliesTo) ? raw.appliesTo : [];
    const types = SIMULATOR_TYPES.filter((type) => rawTypes.map((t) => String(t).toLowerCase()).includes(type));

    const startTime = TIME_RE.test(raw.startTime || '') ? raw.startTime : null;
    const endTime = TIME_RE.test(raw.endTime || '') ? raw.endTime : null;
    const hasWindow = Boolean(startTime && endTime && minutesOf(startTime) < minutesOf(endTime));

    return {
        id: id ? String(id) : null,
        name: String(raw.name || '').trim() || 'Promoción',
        active: raw.active === true,
        kind,
        value: kind === 'comboRigs' || kind === 'comboHours' ? 0 : value,
        buy: kind === 'comboRigs' || kind === 'comboHours' ? buy : null,
        pay: kind === 'comboRigs' || kind === 'comboHours' ? pay : null,
        daysOfWeek: days.length && days.length < 7 ? days : null,
        startDate: DATE_RE.test(raw.startDate || '') ? raw.startDate : null,
        endDate: DATE_RE.test(raw.endDate || '') ? raw.endDate : null,
        startTime: hasWindow ? startTime : null,
        endTime: hasWindow ? endTime : null,
        simulatorTypes: types.length === 1 ? types : null,
        code: raw.code ? normalizeCode(raw.code) : null,
        maxUses: positiveInt(raw.maxUses),
        maxUsesPerCustomer: positiveInt(raw.maxUsesPerCustomer)
    };
}

/* Activa y vigente ese día (sin mirar hora ni simuladores). */
export function promoRunsOn(promo, date) {
    if (!promo?.active || !DATE_RE.test(String(date || ''))) return false;
    if (promo.daysOfWeek && !promo.daysOfWeek.includes(weekdayOf(date))) return false;
    if (promo.startDate && date < promo.startDate) return false;
    if (promo.endDate && date > promo.endDate) return false;
    return true;
}

/* Lo que el sitio puede mostrar: sin código ni límites. */
export function publicPromo(promo) {
    const rest = { ...promo };
    delete rest.code;
    delete rest.maxUses;
    delete rest.maxUsesPerCustomer;
    return rest;
}

/*
 * Una entrada por hora-simulador: { rig, type, start (minutos), price }.
 * prices: { standard, premium } por hora.
 */
export function bookingUnits({ rigs = [], duration = 1, time = '00:00', prices = {} }) {
    const hours = Math.max(0, Math.floor(Number(duration) || 0));
    const start = TIME_RE.test(String(time)) ? minutesOf(time) : 0;
    return rigs.flatMap((rig, index) =>
        Array.from({ length: hours }, (_, hour) => ({
            rig: index,
            type: rig.type === 'premium' ? 'premium' : 'standard',
            start: start + hour * 60,
            price: Number(prices?.[rig.type]) || 0
        }))
    );
}

function unitApplies(promo, unit) {
    if (promo.simulatorTypes && !promo.simulatorTypes.includes(unit.type)) return false;
    if (promo.startTime && (unit.start < minutesOf(promo.startTime) || unit.start >= minutesOf(promo.endTime))) return false;
    return true;
}

function groupBy(units, key) {
    const groups = new Map();
    for (const unit of units) {
        if (!groups.has(unit[key])) groups.set(unit[key], []);
        groups.get(unit[key]).push(unit.price);
    }
    return [...groups.values()];
}

/* Cuánto ahorra una promoción en estas horas-simulador (sin pasarse del total). */
export function promoSavings(promo, units) {
    const eligible = units.filter((unit) => unitApplies(promo, unit));
    if (!eligible.length) return 0;

    const base = units.reduce((sum, unit) => sum + unit.price, 0);
    let savings = 0;

    if (promo.kind === 'percent') {
        savings = eligible.reduce((sum, unit) => sum + unit.price, 0) * promo.value / 100;
    } else if (promo.kind === 'price') {
        savings = eligible.reduce((sum, unit) => sum + Math.max(0, unit.price - promo.value), 0);
    } else if (promo.kind === 'fixed') {
        savings = promo.value;
    } else if (promo.kind === 'comboRigs') {
        // Por cada hora: los simuladores de esa hora, del más caro al más
        // barato, en grupos de `buy`; en cada grupo completo los
        // (buy - pay) más baratos son gratis.
        for (const prices of groupBy(eligible, 'start')) {
            prices.sort((a, b) => b - a);
            for (let i = 0; i + promo.buy <= prices.length; i += promo.buy) {
                savings += prices.slice(i + promo.pay, i + promo.buy).reduce((sum, price) => sum + price, 0);
            }
        }
    } else if (promo.kind === 'comboHours') {
        // Por simulador: cada `buy` horas, (buy - pay) gratis.
        for (const prices of groupBy(eligible, 'rig')) {
            const groups = Math.floor(prices.length / promo.buy);
            savings += groups * (promo.buy - promo.pay) * (prices[0] || 0);
        }
    }

    return round2(Math.min(base, Math.max(0, savings)));
}

/*
 * Todas las ofertas posibles para esta reserva, en orden de preferencia
 * para el empate. Cada una: { kind: 'tuesday'|'promo'|'membership', id,
 * name, code, savings, membership? }.
 *
 * input:
 *   rigs [{ type }], duration, date, time, prices
 *   promotions          normalizadas (normalizePromo); se filtran acá
 *   code                el código que escribió el cliente (o null)
 *   tuesday             false para apagar el martes (default true)
 *   membership          { tier, freeHoursLeft } o null
 */
export function dealCandidates(input) {
    const { rigs = [], duration, date, time, prices, promotions = [], code = null, tuesday = true, membership = null } = input;
    const units = bookingUnits({ rigs, duration, time, prices });
    const base = round2(units.reduce((sum, unit) => sum + unit.price, 0));
    const wanted = normalizeCode(code);
    const out = [];

    if (tuesday !== false && date && weekdayOf(date) === 2) {
        out.push({ kind: 'tuesday', id: null, name: `Martes ${TUESDAY_PERCENT}%`, code: null, savings: round2(base * TUESDAY_PERCENT / 100) });
    }

    const runs = promotions.filter((promo) => promo && promoRunsOn(promo, date));
    const automatic = runs.filter((promo) => !promo.code);
    const coded = wanted ? runs.filter((promo) => promo.code === wanted) : [];

    for (const promo of [...automatic, ...coded]) {
        out.push({ kind: 'promo', id: promo.id, name: promo.name, code: promo.code, savings: promoSavings(promo, units) });
    }

    if (membership && perksFor(membership.tier)) {
        const member = applyMembershipPerks(
            { base, discount: 0, penalty: 0, total: base },
            { tier: membership.tier, rigs, duration, prices, freeHoursLeft: membership.freeHoursLeft || 0 }
        );
        out.push({
            kind: 'membership',
            id: null,
            name: `Membresía ${membership.tier}`,
            code: null,
            savings: member.membershipApplied ? round2(base - member.total) : 0,
            membership: member
        });
    }

    return { base, units, candidates: out };
}

/* La mejor (más ahorro; empate: la primera). null si ninguna ahorra. */
export function bestDeal(candidates) {
    let best = null;
    for (const deal of candidates) {
        if (deal.savings > 0 && (!best || deal.savings > best.savings)) best = deal;
    }
    return best;
}

/*
 * Precio final. Devuelve el bloque `pricing` que se guarda en la reserva:
 *   { base, discount, penalty, total, appliedDeal }
 * más los campos de siempre del martes (tuesday*) o de la membresía
 * (membership*) cuando ganan, para que lo que ya los lee siga igual.
 *
 * lateBooking: config.lateBooking; lead: minutos de anticipación (sin lead,
 * no hay recargo).
 */
export function priceBooking(input) {
    const { lateBooking = null, lead = Infinity } = input;
    const { base, candidates } = dealCandidates(input);
    const deal = bestDeal(candidates);
    const discount = deal ? round2(Math.min(base, deal.savings)) : 0;

    let penalty = 0;
    if (lateBooking?.enabled && lead < Number(lateBooking.thresholdMinutes || 60)) {
        penalty = lateBooking.type === 'fixed'
            ? Number(lateBooking.value || 0)
            : (base - discount) * Number(lateBooking.value || 0) / 100;
    }
    penalty = Math.max(0, round2(penalty));

    const total = round2(Math.max(0, base - discount + penalty));
    const pricing = {
        base,
        discount,
        penalty,
        total,
        appliedDeal: deal
            ? { kind: deal.kind, promoId: deal.id, name: deal.name, code: deal.code, savings: discount }
            : null
    };

    if (deal?.kind === 'tuesday') {
        Object.assign(pricing, {
            beforeTuesdayDiscount: round2(base + penalty),
            tuesdayDiscount: discount,
            tuesdayDiscountPercent: TUESDAY_PERCENT,
            tuesdayPromotionApplied: true
        });
    }

    if (deal?.kind === 'membership') {
        const m = deal.membership;
        Object.assign(pricing, {
            membershipApplied: true,
            membershipTier: m.membershipTier,
            membershipDiscountPercent: m.membershipDiscountPercent,
            membershipFreeHours: m.membershipFreeHours,
            membershipFreeValue: m.membershipFreeValue,
            membershipDiscount: m.membershipDiscount,
            beforeMembershipDiscount: round2(base + penalty)
        });
    }

    return pricing;
}

/* Texto corto de una oferta, para el sitio y el panel ("40% de descuento · jueves · Premium · 14:00–17:00"). */
export function describePromo(promo) {
    const money = (value) => `L ${Number(value).toLocaleString('es-HN', { maximumFractionDigits: 2 })}`;
    const what = {
        percent: () => `${promo.value}% de descuento`,
        price: () => `${money(promo.value)} la hora`,
        fixed: () => `${money(promo.value)} de descuento`,
        comboRigs: () => `${promo.buy}x${promo.pay}: reservá ${promo.buy} simuladores, pagá ${promo.pay}`,
        comboHours: () => `Reservá ${promo.buy} horas, pagá ${promo.pay}`
    }[promo.kind]?.() || '';

    const parts = [what];
    if (promo.simulatorTypes) parts.push(promo.simulatorTypes.includes('premium') ? 'solo Premium' : 'solo Standard');
    if (promo.daysOfWeek) {
        const names = promo.daysOfWeek.map((d) => DAY_NAMES[d]);
        parts.push(names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names.at(-1)}` : names[0]);
    }
    if (promo.startTime) parts.push(`de ${promo.startTime} a ${promo.endTime}`);
    if (promo.startDate && promo.endDate) parts.push(`del ${promo.startDate.split('-').reverse().join('/')} al ${promo.endDate.split('-').reverse().join('/')}`);
    else if (promo.endDate) parts.push(`hasta el ${promo.endDate.split('-').reverse().join('/')}`);
    else if (promo.startDate) parts.push(`desde el ${promo.startDate.split('-').reverse().join('/')}`);
    return parts.filter(Boolean).join(' · ');
}
