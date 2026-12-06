/*
 * api/_lib/booking-pricing.js
 *
 * El precio que se cobra en los dos caminos que reservan:
 *   - api/reservations/create.js        (transferencia / efectivo)
 *   - api/_lib/paypal-reservation.js    (PayPal)
 *
 *   priceForBooking()  antes de la transacción: arma el precio con
 *                      lib/pricing-engine.js (una sola oferta: martes,
 *                      promoción o membresía, la que más ahorre) y revisa el
 *                      código promocional que escribió el cliente.
 *   assertDeal()       dentro de la transacción, antes de escribir: vuelve a
 *                      contar las horas gratis y los usos de la promoción
 *                      (si tiene límite), para que dos reservas a la vez no
 *                      se pasen.
 *
 * Usos de una promoción = reservas vivas con pricing.appliedDeal.promoId ==
 * su id (no cuentan canceladas / rechazadas / vencidas, ni un pago PayPal
 * sin terminar ya vencido: mismas reglas que las horas gratis).
 */

import { adminDb } from './firebase-admin.js';
import { bad, getPromotions } from './reservations.js';
import { assertFreeHours, memberReservations, memberTier, stillHoldsFreeHours, usedThisMonth } from './member-pricing.js';
import { bookingUnits, normalizeCode, priceBooking, promoRunsOn, promoSavings } from '../../lib/pricing-engine.js';
import { RELEASED_STATUSES, perksFor } from '../../lib/membership-perks.js';

async function promoUses(promo, uid, booking, transaction = null) {
    const query = adminDb.collection('reservations').where('pricing.appliedDeal.promoId', '==', promo.id);
    const snapshot = transaction ? await transaction.get(query) : await query.get();
    const live = snapshot.docs
        .map((doc) => ({ id: doc.id, ...doc.data() }))
        .filter((reservation) => !RELEASED_STATUSES.includes(reservation.status))
        .filter((reservation) => stillHoldsFreeHours(reservation, booking));
    return { total: live.length, mine: live.filter((reservation) => reservation.uid === uid).length };
}

function limitReached(promo, uses) {
    return (promo.maxUses && uses.total >= promo.maxUses) || (promo.maxUsesPerCustomer && uses.mine >= promo.maxUsesPerCustomer);
}

const hasLimits = (promo) => Boolean(promo?.maxUses || promo?.maxUsesPerCustomer);

/*
 * booking: { date, time, duration, rigIds }; rigs: [{ id, type }].
 * code: lo que escribió el cliente (vacío = sin código).
 * Devuelve { pricing, tier, promotion } (promotion: la que ganó, o null).
 */
export async function priceForBooking({ uid, rigs, booking, config, lead, code = '', membership = undefined }) {
    const promotions = await getPromotions();
    const typed = String(code ?? '').trim();
    const wanted = typed ? normalizeCode(typed) : null;

    if (typed) {
        const promo = wanted && promotions.find((item) => item.code === wanted);
        if (!promo || !promoRunsOn(promo, booking.date)) {
            throw bad('Ese código no existe o no aplica para esa fecha.');
        }
        const units = bookingUnits({ rigs, duration: booking.duration, time: booking.time, prices: config.prices });
        if (!promoSavings(promo, units)) {
            throw bad('Ese código no aplica a esos simuladores u horario.');
        }
        if (hasLimits(promo) && limitReached(promo, await promoUses(promo, uid, booking))) {
            throw bad('Ese código ya llegó a su límite de usos.', 409);
        }
    }

    // Promociones automáticas con límite que ya se agotaron: no cuentan.
    const usable = [];
    for (const promo of promotions) {
        if (!promo.code && hasLimits(promo) && promoRunsOn(promo, booking.date)) {
            if (limitReached(promo, await promoUses(promo, uid, booking))) continue;
        }
        usable.push(promo);
    }

    let tier = null;
    try {
        tier = await memberTier(uid, membership);
    } catch (error) {
        // Sin poder leer la membresía se cobra sin sus beneficios.
        console.warn('[MEMBRESIA] No se pudo leer el nivel:', error.message);
    }

    const freeHoursLeft = tier
        ? Math.max(0, perksFor(tier).freeHoursPerMonth - usedThisMonth(await memberReservations(uid), booking))
        : 0;

    const pricing = priceBooking({
        rigs,
        duration: booking.duration,
        date: booking.date,
        time: booking.time,
        prices: config.prices,
        promotions: usable,
        code: wanted,
        tuesday: config.tuesdayPromotion !== false,
        membership: tier ? { tier, freeHoursLeft } : null,
        lateBooking: config.lateBooking,
        lead
    });

    const promotion = pricing.appliedDeal?.kind === 'promo'
        ? usable.find((promo) => promo.id === pricing.appliedDeal.promoId) || null
        : null;

    return { pricing, tier, promotion };
}

/*
 * Dentro de la transacción, ANTES de cualquier escritura (Firestore exige
 * leer todo primero).
 */
export async function assertDeal(transaction, { uid, pricing, booking, promotion = null }) {
    await assertFreeHours(transaction, { uid, pricing, booking });

    if (hasLimits(promotion) && limitReached(promotion, await promoUses(promotion, uid, booking, transaction))) {
        throw bad('La promoción se agotó mientras reservabas. Volvé a intentarlo.', 409);
    }
}
