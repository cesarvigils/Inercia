/*
 * POST /api/paypal/cancel-order
 *
 * Called by the frontend when the user backs out of PayPal checkout
 * (closes the popup, clicks cancel, etc). Only cancels a reservation
 * that is still 'payment_pending' or 'payment_failed' and belongs to the
 * logged-in user — an already-approved reservation cannot be cancelled
 * this way. Delegates the actual state change (status update + freeing
 * the reservationLocks) to releasePaypalReservation() in
 * api/_lib/paypal-reservation.js.
 *
 * Body: { reservationId: string }
 */

import { method, json, fail, requireUser, rateLimit } from '../_lib/http.js';
import { adminDb } from '../_lib/firebase-admin.js';
import { bad } from '../_lib/reservations.js';
import { releasePaypalReservation, recordPaypalFailure } from '../_lib/paypal-reservation.js';

export default async function handler(req, res) {
    try {
        if (!method(req, res, ['POST'])) return;

        const user = await requireUser(req);

        if (!rateLimit(req, res, { key: `paypal-cancel:${user.uid}`, limit: 10, windowMs: 60_000 })) return;

        const reservationId = String(req.body?.reservationId || '').trim();

        if (!reservationId) throw bad('Reserva inválida.');

        const ref = adminDb.doc(`reservations/${reservationId}`);
        const snapshot = await ref.get();

        if (!snapshot.exists) return json(res, 200, { ok: true });

        const reservation = snapshot.data();

        if (reservation.uid !== user.uid) throw bad('No tenés acceso a esta reserva.', 403);

        if (reservation.status === 'approved') {
            throw bad('La reserva ya fue pagada y aprobada.', 409);
        }

        if (!['payment_pending', 'payment_failed'].includes(reservation.status)) {
            return json(res, 200, { ok: true, status: reservation.status });
        }

        // Lo que pasó del lado del cliente: el cliente cerró PayPal
        // ('cancelled') o PayPal dio un error ('payment_failed', con el texto).
        const clientReason = req.body?.reason === 'payment_failed' ? 'payment_failed' : 'cancelled';
        const clientError = String(req.body?.detail || '').slice(0, 300) || null;

        const status = await releasePaypalReservation(reservationId, 'cancelled', { clientReason, clientError });

        if (status === 'capturing') {
            throw bad('PayPal está confirmando tu pago. Esperá un momento y revisá MIS RESERVAS.', 409);
        }
        if (status !== 'cancelled') return json(res, 200, { ok: true, status });

        if (clientReason === 'payment_failed') {
            await recordPaypalFailure({
                uid: user.uid,
                stage: 'paypal-error',
                message: clientError,
                reservationId
            });
        }

        return json(res, 200, { ok: true, status: 'cancelled' });
    } catch (error) {
        return fail(res, error);
    }
}
