/*
 * POST /api/paypal/capture-order
 *
 * Called by the frontend right after the buyer approves the PayPal order
 * in the popup (PayPal Buttons onApprove). This is the step that actually
 * takes the buyer's money. Three steps, all in api/_lib/paypal-reservation.js:
 *   1. beginPaypalCapture: is the slot still theirs? The checkout holds it for
 *      15 minutes; if someone else booked it since, nothing is charged.
 *   2. PayPal's "capture" endpoint.
 *   3. settlePaypalPayment: approves the booking, or refunds the payment if
 *      the booking can't stand. The webhook (api/paypal/webhook.js) does this
 *      step too and can race with this endpoint; either order works.
 *
 * Body: { reservationId: string, orderID: string }  (orderID is PayPal's
 * order id, expected to already be saved on the reservation document by
 * api/paypal/create-order.js).
 */

import { method, json, fail, requireUser, rateLimit } from '../_lib/http.js';
import { adminDb } from '../_lib/firebase-admin.js';
import { bad } from '../_lib/reservations.js';
import { paypalRequest } from '../_lib/paypal.js';
import { beginPaypalCapture, endPaypalCapture, settlePaypalPayment } from '../_lib/paypal-reservation.js';

// Digs the actual capture record out of PayPal's nested order response shape.
function captureFromOrder(order) {
    return order?.purchase_units?.[0]?.payments?.captures?.[0] || null;
}

export default async function handler(req, res) {
    try {
        if (!method(req, res, ['POST'])) return;

        const user = await requireUser(req);

        if (!rateLimit(req, res, { key: `paypal-capture:${user.uid}`, limit: 10, windowMs: 60_000 })) return;

        const reservationId = String(req.body?.reservationId || '').trim();
        const orderID = String(req.body?.orderID || '').trim();

        if (!reservationId || !orderID) throw bad('Orden de PayPal inválida.');

        const reservationRef = adminDb.doc(`reservations/${reservationId}`);
        const before = await reservationRef.get();
        if (!before.exists) throw bad('La reserva ya no existe.', 404);

        const reservation = before.data();
        if (reservation.uid !== user.uid) throw bad('No tenés acceso a esta reserva.', 403);

        if (reservation.status === 'approved' && reservation.payment?.paypalCaptureId) {
            return json(res, 200, {
                ok: true,
                status: 'approved',
                code: reservation.code,
                captureId: reservation.payment.paypalCaptureId,
                totalHNL: reservation.pricing?.total,
                amountUSD: reservation.payment?.amountUSD,
                date: reservation.date,
                time: reservation.time,
                duration: reservation.duration
            });
        }

        if (reservation.status !== 'payment_pending') {
            throw bad(`La reserva ya está ${reservation.status}.`, 409);
        }

        /*
         * The PayPal button can create a second order while the first
         * window is still open (a second click, returning to the tab).
         * The second order's reservation replaces the first one for the
         * same slots (claimSlots cancels the customer's own unpaid
         * checkout), so the browser holds the NEW reservation while the
         * customer may approve the OLD order. If that old order was for
         * this same customer, slot, simulators and amount, it pays for this
         * reservation: adopt it instead of refusing the payment.
         */
        const adoptedOrder = reservation.payment?.paypalOrderId !== orderID;
        if (adoptedOrder) {
            const prior = await adminDb
                .collection('reservations')
                .where('payment.paypalOrderId', '==', orderID)
                .get();
            const old = prior.empty ? null : prior.docs[0].data();
            const rigsOf = (r) => JSON.stringify([...(r?.rigIds || (r?.rigs || []).map((rig) => rig.id))].sort());
            const usd = (r) => Number(r?.payment?.amountUSD || 0).toFixed(2);
            const sameBooking =
                old &&
                old.uid === user.uid &&
                old.date === reservation.date &&
                old.time === reservation.time &&
                Number(old.duration) === Number(reservation.duration) &&
                rigsOf(old) === rigsOf(reservation) &&
                usd(old) === usd(reservation);
            if (!sameBooking) {
                console.error('[PAYPAL ORDER MISMATCH]', { reservationId, orderID, found: prior.empty ? null : prior.docs[0].id });
                throw bad('La orden de PayPal no corresponde a esta reserva.', 409);
            }
            console.warn('[PAYPAL ORDER ADOPTED]', { reservationId, orderID, from: prior.docs[0].id });
        }

        // Before any money moves: the slot is still this customer's.
        await beginPaypalCapture(reservationRef, orderID);

        let order;
        let capture;
        try {
            order = await paypalRequest(`/v2/checkout/orders/${encodeURIComponent(orderID)}/capture`, {
                method: 'POST',
                headers: {
                    'PayPal-Request-Id': `capture-${reservationId}-${orderID}`
                },
                body: '{}'
            });

            capture = captureFromOrder(order);
            if (order.status !== 'COMPLETED' || !capture || capture.status !== 'COMPLETED') {
                throw bad('PayPal todavía no confirmó el pago.', 409);
            }
        } catch (error) {
            // If PayPal did take it and only the answer was lost, its webhook
            // settles the payment.
            await endPaypalCapture(reservationRef, reservation.payment?.paypalOrderId)
                .catch((cleanupError) => console.error('[PAYPAL CAPTURE CLEANUP]', cleanupError));
            throw error;
        }

        const { state } = await settlePaypalPayment({
            reservationRef,
            orderID,
            orderStatus: order.status,
            capture,
            approvedBy: 'paypal',
            adopted: adoptedOrder
        });

        if (state === 'refunded') {
            throw bad('Ese horario ya no está disponible. Te devolvimos el pago completo; puede tardar unos días en verse en tu cuenta.', 409);
        }
        if (state !== 'approved') {
            throw bad(`Recibimos tu pago, pero no pudimos confirmar la reserva ${reservation.code}. Escribinos por WhatsApp y lo resolvemos.`, 409);
        }

        return json(res, 200, {
            ok: true,
            status: 'approved',
            code: reservation.code,
            captureId: capture.id,
            totalHNL: reservation.pricing?.total,
            amountUSD: Number(capture.amount.value).toFixed(2),
            currency: 'USD',
            date: reservation.date,
            time: reservation.time,
            duration: reservation.duration
        });
    } catch (error) {
        return fail(res, error);
    }
}
