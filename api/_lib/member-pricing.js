/*
 * api/_lib/member-pricing.js
 *
 * Aplica los beneficios de la membresía (lib/membership-perks.js) al precio
 * de una reserva, en los dos caminos que reservan:
 *   - api/reservations/create.js        (transferencia / efectivo)
 *   - api/_lib/paypal-reservation.js    (PayPal)
 *
 *   priceForMember()   antes de la transacción: decide el precio final
 *                      (martes vs membresía, gana el más barato).
 *   assertFreeHours()  dentro de la transacción, antes de escribir: vuelve a
 *                      contar las horas gratis del mes, para que dos reservas
 *                      al mismo tiempo no gasten las mismas horas.
 *
 * Horas gratis usadas = suma de pricing.membershipFreeHours de las reservas
 * del miembro con fecha en ese mes que siguen vivas. No cuentan:
 *   - canceladas / rechazadas / vencidas (RELEASED_STATUSES);
 *   - un pago PayPal sin terminar ya vencido (paymentPendingExpiresAt);
 *   - un pago PayPal sin terminar del mismo miembro sobre los mismos
 *     simuladores y horario: claimSlots() lo cancela en esta misma
 *     transacción (reintento de pago).
 */

import { adminDb } from './firebase-admin.js';
import { getMembership, isMembershipActive } from './membership.js';
import { getPlan } from './membership-plans.js';
import { applyTuesdayPromotion, bad, hm } from './reservations.js';
import {
    applyMembershipPerks,
    freeHoursUsed,
    monthOf,
    perksFor,
    pickBestPricing
} from '../../lib/membership-perks.js';

function millis(value) {
    if (!value) return null;
    if (typeof value.toMillis === 'function') return value.toMillis();
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : null;
}

/* Tier con beneficios ('Gold' | 'Platino' | 'Zafiro') o null. */
export async function memberTier(uid, membership = undefined) {
    const current = membership === undefined ? await getMembership(uid) : membership;
    if (!isMembershipActive(current) || !current?.planId) return null;

    const plan = await getPlan(current.planId);
    return perksFor(plan?.tier) ? plan.tier : null;
}

function memberReservationsQuery(uid) {
    return adminDb.collection('reservations').where('uid', '==', uid);
}

export async function memberReservations(uid, transaction = null) {
    const query = memberReservationsQuery(uid);
    const snapshot = transaction ? await transaction.get(query) : await query.get();
    return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

/*
 * Pagos PayPal sin terminar que ya no ocupan horas (ver arriba).
 * booking: { date, time, duration, rigIds } de la reserva que se esta creando.
 */
export function stillHoldsFreeHours(reservation, booking, now = Date.now()) {
    if (reservation.status !== 'payment_pending') return true;

    const expires = millis(reservation.paymentPendingExpiresAt);
    if (expires !== null && expires <= now) return false;

    if (!booking || reservation.date !== booking.date) return true;

    const start = hm(reservation.time);
    const end = start + (Number(reservation.duration) || 0) * 60;
    const newStart = hm(booking.time);
    const newEnd = newStart + (Number(booking.duration) || 0) * 60;
    const sharesRig = (reservation.rigs || []).some((rig) => booking.rigIds.includes(rig?.id));

    // Se pisa con la nueva: claimSlots() la cancela.
    return !(sharesRig && start < newEnd && newStart < end);
}

export function usedThisMonth(reservations, booking, now = Date.now()) {
    return freeHoursUsed(
        reservations.filter((reservation) => stillHoldsFreeHours(reservation, booking, now)),
        monthOf(booking.date)
    );
}

/*
 * pricing: el de priceReservation() (sin martes).
 * Devuelve { pricing, tier } con el precio final.
 */
export async function priceForMember({ uid, pricing, booking, rigs, prices, membership = undefined }) {
    const withTuesday = applyTuesdayPromotion(pricing, booking.date);

    let tier = null;
    try {
        tier = await memberTier(uid, membership);
    } catch (error) {
        // Sin poder leer la membresía se cobra el precio normal.
        console.warn('[MEMBRESIA] No se pudo leer el nivel:', error.message);
    }
    if (!tier) return { pricing: withTuesday, tier: null };

    const used = usedThisMonth(await memberReservations(uid), booking);
    const left = Math.max(0, perksFor(tier).freeHoursPerMonth - used);

    const withMember = applyMembershipPerks(pricing, {
        tier,
        rigs,
        duration: booking.duration,
        prices,
        freeHoursLeft: left
    });

    return { pricing: pickBestPricing(withTuesday, withMember), tier };
}

/*
 * Dentro de la transaccion, ANTES de cualquier escritura (Firestore exige
 * leer todo primero).
 */
export async function assertFreeHours(transaction, { uid, pricing, booking }) {
    const hours = Number(pricing?.membershipFreeHours) || 0;
    if (!hours) return;

    const perks = perksFor(pricing.membershipTier);
    const used = usedThisMonth(await memberReservations(uid, transaction), booking);

    if (!perks || used + hours > perks.freeHoursPerMonth) {
        throw bad('Tus horas gratis de este mes cambiaron mientras reservabas. Volvé a intentarlo.', 409);
    }
}

/*
 * Una reserva que queda en L 0 con las horas gratis no pasa por PayPal ni
 * necesita comprobante: se reserva con "Pago en el local".
 */
export function assertPayable(pricing, payment) {
    if (pricing?.membershipApplied && Number(pricing.total) <= 0 && payment !== 'efectivo') {
        throw bad('Con tus horas gratis esta reserva no tiene costo. Elegí EFECTIVO (pago en el local) para confirmarla.');
    }
}
