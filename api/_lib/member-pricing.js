/*
 * api/_lib/member-pricing.js
 *
 * La parte de la membresía en el precio de una reserva (el precio en sí lo
 * arma api/_lib/booking-pricing.js con lib/pricing-engine.js):
 *
 *   memberTier()       nivel con beneficios del cliente (PayPal o dado a
 *                      mano en el panel).
 *   usedThisMonth()    horas gratis ya usadas en el mes de la reserva.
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
import { getMembership, isManualMembership, isMembershipActive } from './membership.js';
import { getPlan } from './membership-plans.js';
import { bad, hm } from './reservations.js';
import { freeHoursUsed, monthOf, perksFor } from '../../lib/membership-perks.js';

function millis(value) {
    if (!value) return null;
    if (typeof value.toMillis === 'function') return value.toMillis();
    const ms = new Date(value).getTime();
    return Number.isFinite(ms) ? ms : null;
}

/* Tier con beneficios ('Gold' | 'Platino' | 'Zafiro') o null. */
export async function memberTier(uid, membership = undefined) {
    const current = membership === undefined ? await getMembership(uid) : membership;
    if (!isMembershipActive(current)) return null;

    // Dada a mano en el panel: el nivel está en el documento.
    if (isManualMembership(current)) return perksFor(current.tier) ? current.tier : null;
    if (!current?.planId) return null;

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
 * Una reserva que queda en L 0 (horas gratis o una promoción del 100%) no
 * pasa por PayPal ni necesita comprobante: se confirma con EFECTIVO. Si hay
 * algo que pagar, EFECTIVO es solo para miembros.
 */
export function assertPayable(pricing, payment, { member = false } = {}) {
    const free = Number(pricing?.total) <= 0;
    if (free && payment !== 'efectivo') {
        throw bad(pricing.membershipApplied
            ? 'Con tus horas gratis esta reserva no tiene costo. Elegí EFECTIVO (pago en el local) para confirmarla.'
            : 'Esta reserva no tiene costo. Elegí EFECTIVO para confirmarla.');
    }
    if (!free && payment === 'efectivo' && !member) {
        throw bad('El pago en efectivo está disponible únicamente para miembros con una suscripción activa.', 403);
    }
}
