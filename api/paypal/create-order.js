/*
 * POST /api/paypal/create-order
 *
 * First step of the PayPal checkout flow. Given the booking details in
 * the request body (date, time, duration, rigIds, ...), this:
 *   1. Validates and prices the reservation, then writes it to Firestore
 *      as 'payment_pending' (and locks the requested rig/time slots) via
 *      createPaypalPendingReservation() — see api/_lib/paypal-reservation.js
 *      for the full transaction logic.
 *   2. Creates a matching PayPal order (CAPTURE intent, amount in USD)
 *      and stores its order id back onto the reservation.
 *   3. Returns the PayPal orderID to the frontend, which uses it to render
 *      the PayPal Buttons popup.
 *
 * If anything fails after the reservation was created but before this
 * responds successfully, the catch block releases the reservation (marks
 * it 'payment_failed' and frees its locks) so the slot doesn't stay stuck
 * as reserved.
 */

import { FieldValue } from 'firebase-admin/firestore';
import { method, json, fail, requireUser, rateLimit } from '../_lib/http.js';
import { bad } from '../_lib/reservations.js';
import { paypalRequest } from '../_lib/paypal.js';
import { parsePhone } from '../../lib/phone.js';
import {
    createPaypalPendingReservation,
    releasePaypalReservation,
    recordPaypalFailure
} from '../_lib/paypal-reservation.js';

export default async function handler(req, res) {
    let draft = null;
    let uid = null;

    try {
        if (!method(req, res, ['POST'])) return;

        const user = await requireUser(req);
        if (!user?.uid) throw bad('Tenés que iniciar sesión.', 401);
        uid = user.uid;

        if (!rateLimit(req, res, { key: `paypal-create:${user.uid}`, limit: 5, windowMs: 60_000 })) return;

        draft = await createPaypalPendingReservation(user, req.body || {});

        const payer = buildPayer(draft.customer);
        const orderBody = {
            intent: 'CAPTURE',
            // Sin esto, PayPal asume que puede haber un envío físico y
            // el formulario de tarjeta de invitado pide una dirección
            // de envío/facturación completa (calle, apto, ciudad,
            // estado, ZIP) con el país por defecto en EE. UU. — nada
            // de eso aplica a una reserva de simulador, y es screen
            // extra donde un cliente hondureño no tiene qué poner en
            // "estado" o "ZIP code" al estilo estadounidense.
            application_context: {
                shipping_preference: 'NO_SHIPPING',
                user_action: 'PAY_NOW',
                brand_name: 'Simuladores Inercia'
            },
            purchase_units: [
                {
                    reference_id: draft.reservationRef.id,
                    custom_id: draft.reservationRef.id,
                    invoice_id: draft.reservationCode,
                    description: `Reserva ${draft.reservationCode} - Simuladores Inercia`,
                    amount: {
                        currency_code: 'USD',
                        value: draft.amountUSD
                    }
                }
            ]
        };

        let order;
        try {
            order = await paypalRequest('/v2/checkout/orders', {
                method: 'POST',
                headers: { 'PayPal-Request-Id': `reservation-${draft.reservationRef.id}` },
                body: JSON.stringify(payer ? { ...orderBody, payer } : orderBody)
            });
        } catch (error) {
            // Si PayPal rechaza los datos precargados del cliente, no
            // bloqueamos el pago: reintentamos sin ellos (nuevo Request-Id
            // para que no devuelva la respuesta fallida en caché).
            if (!payer) throw error;
            console.warn('[PAYPAL CREATE] payer prefill rejected, retrying without it', error?.message);
            order = await paypalRequest('/v2/checkout/orders', {
                method: 'POST',
                headers: { 'PayPal-Request-Id': `reservation-${draft.reservationRef.id}-nopayer` },
                body: JSON.stringify(orderBody)
            });
        }

        if (!order?.id || order.status !== 'CREATED') {
            throw new Error('PayPal no creó la orden correctamente.');
        }

        await draft.reservationRef.update({
            'payment.paypalOrderId': order.id,
            'payment.paypalOrderStatus': order.status,
            updatedAt: FieldValue.serverTimestamp()
        });

        return json(res, 201, {
            orderID: order.id,
            reservationId: draft.reservationRef.id,
            code: draft.reservationCode,
            totalHNL: Number(draft.pricing.total),
            amountUSD: draft.amountUSD,
            currency: 'USD',
            exchangeRate: draft.exchangeRate
        });
    } catch (error) {
        const body = req.body || {};
        // Only signed-in customers: anyone can call this URL, and every record
        // is a Firestore write.
        if (uid) await recordPaypalFailure({
            uid,
            stage: 'create-order',
            message: error?.message,
            status: error?.status || 500,
            reservationId: draft?.reservationRef?.id || null,
            details: {
                date: String(body.date || '').slice(0, 10),
                time: String(body.time || '').slice(0, 5),
                duration: Number(body.duration) || null,
                rigs: Array.isArray(body.rigIds) ? body.rigIds.length : 0
            }
        });
        if (draft?.reservationRef?.id) {
            await releasePaypalReservation(draft.reservationRef.id, 'payment_failed')
                .catch((cleanupError) => console.error('[PAYPAL CREATE CLEANUP]', cleanupError));
        }
        return fail(res, error);
    }
}

/*
 * Precarga el formulario de tarjeta de invitado de PayPal con los datos
 * del cliente. Sin esto PayPal asume EE. UU. (por el locale del navegador),
 * fija el celular en "+1" y rechaza números hondureños (+504). Con el país
 * y el número nacional, el formulario abre con el código correcto.
 */
export function buildPayer(customer = {}) {
    const parsed = parsePhone(customer.phoneNumber || '');
    const country = parsed?.country;
    if (!country || !country.lengths.includes(parsed.national.length)) return null;

    const payer = { address: { country_code: country.iso } };

    payer.phone = {
        phone_type: 'MOBILE',
        phone_number: { national_number: parsed.national }
    };

    const email = String(customer.email || '').trim();
    if (email && email.length <= 254) payer.email_address = email;

    const parts = String(customer.name || '').trim().split(/\s+/).filter(Boolean);
    if (parts.length) {
        payer.name = { given_name: parts[0].slice(0, 140) };
        if (parts.length > 1) payer.name.surname = parts.slice(1).join(' ').slice(0, 140);
    }

    return payer;
}
