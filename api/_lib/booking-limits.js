/*
 * api/_lib/booking-limits.js
 *
 * Cuánto puede apartar un cliente sin que el equipo lo haya confirmado. Un
 * horario queda ocupado desde que se manda la reserva, así que sin límite una
 * sola cuenta (y una sola foto como comprobante) podía llenar el calendario.
 *
 * Las dos funciones corren dentro de la transacción, antes de escribir.
 */

import { adminDb } from './firebase-admin.js';
import { bad, localParts } from './reservations.js';
import { stillHoldsFreeHours } from './member-pricing.js';

/* Reservas de hoy en adelante sin confirmar, por cliente y por estado. */
export const MAX_UNCONFIRMED = 5;

const MESSAGES = {
    pending: `Ya tenés ${MAX_UNCONFIRMED} reservas esperando confirmación. Cuando el equipo las revise vas a poder hacer más; si es urgente, escribinos por WhatsApp.`,
    payment_pending: `Ya tenés ${MAX_UNCONFIRMED} pagos de PayPal sin terminar. Esperá unos minutos y volvé a intentar.`
};

export async function assertBookingLimit(transaction, { uid, status, booking }) {
    const snapshot = await transaction.get(
        adminDb.collection('reservations').where('uid', '==', uid).where('status', '==', status)
    );
    const today = localParts().date;
    const open = snapshot.docs
        .map((doc) => doc.data())
        // Sin contar los pagos vencidos ni el que esta reserva reemplaza.
        .filter((reservation) => reservation.date >= today && stillHoldsFreeHours(reservation, booking));

    if (open.length >= MAX_UNCONFIRMED) throw bad(MESSAGES[status], 409);
}

export async function assertProofUnused(transaction, path) {
    const snapshot = await transaction.get(
        adminDb.collection('reservations').where('paymentProof.path', '==', path)
    );
    if (!snapshot.empty) throw bad('Ese comprobante ya se usó en otra reserva. Subí el de esta.', 409);
}
