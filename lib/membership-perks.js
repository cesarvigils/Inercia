/*
 * lib/membership-perks.js
 *
 * Beneficios de cada membresía y cómo cambian el precio de una reserva.
 * Lo usan el servidor (api/_lib/member-pricing.js, que es el que cobra) y
 * el navegador (vista previa del precio en reservas, lista de beneficios en
 * /suscripcion y en el perfil). El navegador solo muestra: el precio real
 * siempre lo calcula el servidor.
 *
 * Reglas:
 *   - Descuento: % sobre las horas que se pagan. Gold no aplica en
 *     simuladores Premium (ni descuento ni horas gratis).
 *   - Horas gratis por mes: horas-simulador sin costo cada mes calendario
 *     (el mes de la FECHA de la reserva, hora de Honduras). Se usan primero
 *     en las horas más caras. Reservas canceladas, rechazadas o vencidas
 *     devuelven sus horas.
 *   - Martes (50%): gana lo que más le ahorre al cliente, nunca los dos. Si
 *     gana el martes, no se gastan horas gratis.
 *   - Multiplicador de puntos y kit: solo se muestran (todavía no hay
 *     sistema de puntos).
 */

export const MEMBERSHIP_PERKS = Object.freeze({
    Gold: Object.freeze({
        discountPercent: 10,
        pointsMultiplier: 1.5,
        freeHoursPerMonth: 4,
        premium: false,
        kit: Object.freeze({ termo: true, camiseta: true, guantes: false }),
        payAtVenue: true
    }),
    Platino: Object.freeze({
        discountPercent: 15,
        pointsMultiplier: 1.75,
        freeHoursPerMonth: 12,
        premium: true,
        kit: Object.freeze({ termo: true, camiseta: true, guantes: false }),
        payAtVenue: true
    }),
    Zafiro: Object.freeze({
        discountPercent: 20,
        pointsMultiplier: 2,
        freeHoursPerMonth: 20,
        premium: true,
        kit: Object.freeze({ termo: true, camiseta: true, guantes: true }),
        payAtVenue: true
    })
});

export function perksFor(tier) {
    return Object.prototype.hasOwnProperty.call(MEMBERSHIP_PERKS, tier) ? MEMBERSHIP_PERKS[tier] : null;
}

const KIT_LABELS = { termo: 'Termo', camiseta: 'Camiseta', guantes: 'Guantes' };

/* Lista de beneficios para mostrar (sin HTML: el que la pinta escapa). */
export function perkLines(tier) {
    const perks = perksFor(tier);
    if (!perks) return [];

    const kit = Object.keys(KIT_LABELS).filter((key) => perks.kit[key]).map((key) => KIT_LABELS[key]);

    return [
        `${perks.discountPercent}% de descuento en reservas${perks.premium ? '' : ' (solo simuladores Standard)'}`,
        `${perks.freeHoursPerMonth} horas gratis al mes${perks.premium ? '' : ' en simuladores Standard'}`,
        `Puntos x${perks.pointsMultiplier}`,
        `Kit: ${kit.join(', ')}`,
        'Pago de reservas en el local'
    ];
}

// Estados que NO gastan horas gratis (la reserva no se va a jugar).
export const RELEASED_STATUSES = Object.freeze(['cancelled', 'rejected', 'expired', 'payment_failed']);

export function monthOf(date) {
    return /^\d{4}-\d{2}/.test(String(date || '')) ? String(date).slice(0, 7) : null;
}

/* Horas gratis ya usadas en ese mes (YYYY-MM) por estas reservas del miembro. */
export function freeHoursUsed(reservations, month, { exceptId = null } = {}) {
    return (reservations || [])
        .filter((reservation) => reservation && reservation.id !== exceptId)
        .filter((reservation) => monthOf(reservation.date) === month)
        .filter((reservation) => !RELEASED_STATUSES.includes(reservation.status))
        .reduce((sum, reservation) => sum + (Number(reservation.pricing?.membershipFreeHours) || 0), 0);
}

const round2 = (value) => Math.round(value * 100) / 100;

/*
 * Precio con los beneficios de la membresía. `pricing` es el de
 * priceReservation() (base, discount, penalty, total), SIN el martes.
 * Devuelve el pricing nuevo con los campos membership*.
 */
export function applyMembershipPerks(pricing, { tier, rigs, duration, prices, freeHoursLeft = 0 }) {
    const perks = perksFor(tier);
    if (!perks) return null;

    const hours = Math.max(0, Math.floor(Number(duration) || 0));

    // Una entrada por hora-simulador elegible, la más cara primero.
    const eligible = (rigs || [])
        .filter((rig) => perks.premium || rig.type !== 'premium')
        .flatMap((rig) => Array.from({ length: hours }, () => Number(prices?.[rig.type]) || 0))
        .sort((a, b) => b - a);

    const freeHours = Math.min(Math.max(0, Math.floor(Number(freeHoursLeft) || 0)), eligible.length);
    const freeValue = round2(eligible.slice(0, freeHours).reduce((sum, price) => sum + price, 0));
    const paidEligible = eligible.slice(freeHours).reduce((sum, price) => sum + price, 0);
    const memberDiscount = round2(paidEligible * perks.discountPercent / 100);

    // Nunca mas de lo que queda despues de otras promociones (el recargo por
    // reservar tarde se sigue cobrando).
    const room = Math.max(0, Number(pricing.base || 0) - Number(pricing.discount || 0));
    const savings = round2(Math.min(room, freeValue + memberDiscount));
    const before = Number(pricing.total || 0);

    return {
        ...pricing,
        membershipApplied: savings > 0,
        membershipTier: tier,
        membershipDiscountPercent: perks.discountPercent,
        membershipFreeHours: savings > 0 ? freeHours : 0,
        membershipFreeValue: savings > 0 ? Math.min(freeValue, savings) : 0,
        membershipDiscount: savings > 0 ? round2(savings - Math.min(freeValue, savings)) : 0,
        beforeMembershipDiscount: before,
        total: round2(Math.max(0, before - savings))
    };
}

/*
 * Martes vs membresia: gana el total mas bajo. Empate: martes (asi no se
 * gastan horas gratis). Sin ahorro de membresia: martes / precio normal.
 */
export function pickBestPricing(withTuesday, withMembership) {
    if (!withMembership || !withMembership.membershipApplied) return withTuesday;
    return Number(withMembership.total) < Number(withTuesday.total) ? withMembership : withTuesday;
}
