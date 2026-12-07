/*
 * lib/coins.js
 *
 * INERCIA COINS: reglas puras (sin Firestore), para el servidor
 * (api/_lib/coins.js, el que acredita) y para pruebas.
 *
 * Cómo se ganan:
 *   - Por cada reserva APROBADA que ya terminó (fecha + hora + duración,
 *     hora de Honduras).
 *   - 1 coin por cada `lempirasPerCoin` lempiras pagados (pricing.total,
 *     sin ISV; por defecto L 10 = 1 coin), redondeado hacia abajo.
 *   - Multiplicado por la membresía que tenía el cliente al reservar:
 *     Gold x1.5, Platino x1.75, Zafiro x2 (lib/membership-perks.js,
 *     pointsMultiplier). Sin membresía, x1.
 *   - Lo gratis (horas de membresía, total L 0) no da coins.
 *
 * Si la reserva se cancela o se rechaza después de acreditar, se
 * descuentan (ver api/_lib/coins.js).
 *
 * Ajustes en settings/coins: { enabled, lempirasPerCoin }. APAGADO por
 * defecto: solo acredita si settings/coins tiene enabled: true.
 */

import { perksFor } from './membership-perks.js';

export const COINS_NAME = 'Inercia Coins';

export const COIN_DEFAULTS = Object.freeze({
    enabled: false,
    lempirasPerCoin: 10
});

// Estados que quitan los coins de una reserva que ya los había dado.
export const COIN_REVERSAL_STATUSES = Object.freeze(['cancelled', 'rejected']);

export function normalizeCoinSettings(raw = {}) {
    const rate = Number(raw?.lempirasPerCoin);
    return {
        enabled: raw?.enabled === true,
        lempirasPerCoin: Number.isFinite(rate) && rate > 0 ? rate : COIN_DEFAULTS.lempirasPerCoin
    };
}

export function coinMultiplier(tier) {
    const multiplier = Number(perksFor(tier)?.pointsMultiplier);
    return Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 1;
}

/*
 * Membresía que tenía el cliente al reservar. Las reservas nuevas la
 * guardan en membershipTierAtBooking; si ganó la oferta de membresía
 * también está en pricing.membershipTier. Devuelve undefined cuando la
 * reserva no lo dice (reservas viejas): ahí se usa la membresía actual.
 */
export function bookingTier(reservation) {
    if (reservation && Object.prototype.hasOwnProperty.call(reservation, 'membershipTierAtBooking')) {
        return perksFor(reservation.membershipTierAtBooking) ? reservation.membershipTierAtBooking : null;
    }
    const fromPricing = reservation?.pricing?.membershipTier;
    return perksFor(fromPricing) ? fromPricing : undefined;
}

/* Lempiras pagados (sin ISV) que cuentan para coins. */
export function paidAmount(reservation) {
    const total = Number(reservation?.pricing?.total);
    return Number.isFinite(total) && total > 0 ? total : 0;
}

export function coinsForReservation(reservation, tier, settings = COIN_DEFAULTS) {
    const { lempirasPerCoin } = normalizeCoinSettings(settings);
    const base = Math.floor(paidAmount(reservation) / lempirasPerCoin);
    return Math.floor(base * coinMultiplier(tier));
}

function minutesOf(time) {
    const [h, m] = String(time || '').split(':').map(Number);
    return Number.isFinite(h) ? h * 60 + (Number.isFinite(m) ? m : 0) : null;
}

/*
 * ¿Ya terminó la sesión? now: { date: 'YYYY-MM-DD', minutes } en hora de
 * Honduras (localParts() de api/_lib/reservations.js).
 */
export function reservationEnded(reservation, now) {
    const date = String(reservation?.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    if (date < now.date) return true;
    if (date > now.date) return false;

    const start = minutesOf(reservation.time);
    const hours = Number(reservation.duration) || 1;
    return start !== null && start + hours * 60 <= now.minutes;
}

export function earnEntryId(reservationId) {
    return `reservation_${reservationId}`;
}

export function reversalEntryId(reservationId) {
    return `reservation_${reservationId}_reversal`;
}
