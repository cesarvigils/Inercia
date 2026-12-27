/*
 * api/_lib/paypal-reservation.js
 *
 * Builds and persists a "payment_pending" reservation for the PayPal
 * checkout flow. This is the bridge between the booking rules in
 * reservations.js and the PayPal order in api/paypal/create-order.js.
 *
 * Flow:
 *   1. api/paypal/create-order.js calls createPaypalPendingReservation(user, body).
 *   2. That calls buildPaypalReservationData() to validate the request,
 *      price it, and build the full Firestore document to write.
 *   3. It then runs a Firestore transaction that (a) checks none of the
 *      required reservationLocks/<slotId> documents already exist (i.e.
 *      the rig/time isn't already booked or held), (b) creates those lock
 *      documents, and (c) creates the reservation document itself, all
 *      atomically — this is what prevents double-booking.
 *   4. If the user never completes payment, releasePaypalReservation()
 *      is called (e.g. from a cancel/expire path) to mark the reservation
 *      as cancelled/expired and delete its locks so the slot frees up.
 *
 * Pricing (Tuesday 50%, promotions, membership: one deal, the best one)
 * lives in ./booking-pricing.js and lockdown enforcement in
 * ./reservations.js (getActiveLockdowns/findOverlappingLockdown); both are
 * called the same way
 * from api/reservations/create.js's bank-transfer path, so both payment
 * methods behave identically.
 */

import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { adminDb } from './firebase-admin.js';
import { hasFullName } from '../../lib/person-name.js';
import { normalizePhone } from '../../lib/phone.js';
import {
    getConfig,
    validateWhen,
    getActiveLockdowns,
    findOverlappingLockdown,
    isRigBookable,
    claimSlots,
    findBlockingLocks,
    isCapturing,
    localParts,
    expiresAt,
    hm,
    slotIds,
    code,
    bad
} from './reservations.js';
import { getPaypalRate, hnlToUsd, paypalRequest } from './paypal.js';
import { assertPayable } from './member-pricing.js';
import { assertDeal, priceForBooking } from './booking-pricing.js';
import { assertBookingLimit } from './booking-limits.js';

const MAX_RIGS = 10;
const CHECKOUT_TTL_MINUTES = 15;

export async function buildPaypalReservationData(user, body) {
    const config = await getConfig();
    const when = validateWhen(body.date, body.time, body.duration, config);

    const lockdowns = await getActiveLockdowns(body.date);
    const overlappingLockdown = findOverlappingLockdown(lockdowns, when.start, when.end);
    if (overlappingLockdown) {
        throw bad(
            overlappingLockdown.reason
                ? `Horario no disponible: ${overlappingLockdown.reason}.`
                : 'Este horario no está disponible temporalmente.',
            409
        );
    }

    if (!Array.isArray(body.rigIds) || body.rigIds.length === 0 || body.rigIds.length > MAX_RIGS) {
        throw bad('Seleccioná al menos un simulador válido.');
    }

    const uniqueRigIds = [...new Set(body.rigIds.map((id) => String(id).trim()))].filter(Boolean);
    if (uniqueRigIds.length === 0 || uniqueRigIds.length > MAX_RIGS) {
        throw bad('La selección de simuladores es inválida.');
    }

    const profileDoc = await adminDb.doc(`users/${user.uid}`).get();
    const profile = profileDoc.exists ? profileDoc.data() || {} : {};

    const customer = {
        name: String(profile.name || user.name || '').trim(),
        email: String(profile.email || user.email || '').trim().toLowerCase(),
        phoneNumber: normalizePhone(profile.phone || profile.phoneNumber || '')
    };

    if (!hasFullName(customer.name)) throw bad('Falta tu apellido. Completá tus datos para reservar.');
    if (!customer.email) throw bad('Tu cuenta no tiene un correo registrado.');
    if (!customer.phoneNumber) throw bad('Tu cuenta no tiene un número de teléfono registrado.');

    const rigRefs = uniqueRigIds.map((id) => adminDb.doc(`rigs/${id}`));
    const rigDocs = await adminDb.getAll(...rigRefs);

    if (rigDocs.some((snapshot) => !snapshot.exists)) {
        throw bad('Uno de los simuladores seleccionados no existe.');
    }

    const rigs = rigDocs.map((snapshot) => {
        const data = snapshot.data() || {};
        return {
            id: snapshot.id,
            name: String(data.name || '').trim(),
            type: String(data.type || '').trim().toLowerCase(),
            order: Number(data.order),
            bookable: isRigBookable(data)
        };
    });

    if (rigs.some((rig) => !rig.bookable)) {
        throw bad('Uno de los simuladores seleccionados no está disponible.');
    }
    if (rigs.some((rig) => !['standard', 'premium'].includes(rig.type))) {
        throw bad('Uno de los simuladores tiene una configuración inválida.');
    }

    // Una sola oferta (martes, promoción o membresía): la que más ahorra.
    // Mismo cálculo que transferencia/efectivo (api/_lib/booking-pricing.js).
    const booking = {
        date: body.date,
        time: body.time,
        duration: Number(body.duration),
        rigIds: rigs.map((rig) => rig.id)
    };
    const { pricing, promotion, tier } = await priceForBooking({
        uid: user.uid,
        rigs,
        booking,
        config,
        lead: when.lead,
        code: body.promoCode
    });
    assertPayable(pricing, 'paypal');

    const exchangeRate = await getPaypalRate();
    const amountUSD = hnlToUsd(pricing.total, exchangeRate);

    const reservationRef = adminDb.collection('reservations').doc();
    const reservationCode = code();

    const lockRefs = rigs.flatMap((rig) =>
        slotIds(
            body.date,
            when.start,
            when.end,
            config.slotMinutes,
            rig.id
        ).map((id) => adminDb.doc(`reservationLocks/${id}`))
    );

    const paymentPendingExpiresAt = Timestamp.fromMillis(
        Date.now() + CHECKOUT_TTL_MINUTES * 60 * 1000
    );

    return {
        reservationRef,
        reservationCode,
        lockRefs,
        booking,
        customer,
        rigs,
        pricing,
        promotion,
        exchangeRate,
        amountUSD,
        paymentPendingExpiresAt,
        reservationData: {
            code: reservationCode,
            uid: user.uid,
            customer,
            date: body.date,
            time: body.time,
            duration: Number(body.duration),
            rigs: rigs.map((rig) => ({
                id: rig.id,
                name: rig.name,
                type: rig.type,
                order: rig.order
            })),
            payment: {
                method: 'paypal',
                status: 'pending',
                totalHNL: Number(pricing.total),
                currency: 'USD',
                amountUSD,
                exchangeRate,
                paypalOrderId: null,
                paypalCaptureId: null,
                paidAt: null,
                refundedHNL: 0,
                refundedUSD: '0.00'
            },
            paymentVerification: {
                required: false,
                status: 'not_required',
                verifiedAt: null,
                verifiedBy: null
            },
            confirmation: {
                status: 'payment_pending',
                whatsapp: {
                    pendingStatus: 'skip',
                    approvedStatus: 'pending',
                    pdfStatus: 'pending'
                }
            },
            pricing,
            // Membresía al reservar: multiplica los INERCIA COINS (api/_lib/coins.js).
            membershipTierAtBooking: tier || null,
            promotionIds: promotion ? [promotion.id] : [],
            status: 'payment_pending',
            paymentPendingExpiresAt,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        }
    };
}

export async function createPaypalPendingReservation(user, body) {
    const draft = await buildPaypalReservationData(user, body);

    await adminDb.runTransaction(async (transaction) => {
        // Antes de escribir: que las horas gratis sigan disponibles.
        await assertDeal(transaction, { uid: user.uid, pricing: draft.pricing, booking: draft.booking, promotion: draft.promotion });
        await assertBookingLimit(transaction, { uid: user.uid, status: 'payment_pending', booking: draft.booking });
        await claimSlots(transaction, draft.lockRefs, user.uid);

        for (const lockRef of draft.lockRefs) {
            // set(), not create(): a lock doc may already exist here from an
            // expired-but-undeleted checkout attempt or a booking that no
            // longer holds it (claimSlots() above already confirmed it no
            // longer blocks) — create() would throw "already exists" on that
            // doc instead of overwriting it.
            transaction.set(lockRef, {
                reservationId: draft.reservationRef.id,
                uid: user.uid,
                paymentPending: true,
                expiresAt: draft.paymentPendingExpiresAt,
                createdAt: FieldValue.serverTimestamp()
            });
        }

        transaction.create(draft.reservationRef, draft.reservationData);
    });

    return draft;
}

/*
 * Frees an unpaid checkout. In a transaction, so it can't undo a payment that
 * is being taken or was just approved. Returns the resulting status, or
 * 'capturing' when PayPal is taking the money right now (nothing changes).
 */
export async function releasePaypalReservation(reservationId, reason = 'cancelled', client = null) {
    const reservationRef = adminDb.doc(`reservations/${reservationId}`);
    const locksQuery = adminDb.collection('reservationLocks').where('reservationId', '==', reservationId);

    return adminDb.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(reservationRef);
        const locks = await transaction.get(locksQuery);
        if (!snapshot.exists) return null;

        const reservation = snapshot.data();
        if (!['payment_pending', 'payment_failed'].includes(reservation.status)) return reservation.status;
        if (isCapturing(reservation)) return 'capturing';

        transaction.update(reservationRef, {
            status: reason,
            'confirmation.status': reason,
            'payment.status': reason,
            ...(client ? {
                'payment.clientReason': client.clientReason || null,
                'payment.clientError': client.clientError || null
            } : {}),
            updatedAt: FieldValue.serverTimestamp()
        });
        for (const lock of locks.docs) {
            transaction.delete(adminDb.doc(`reservationLocks/${lock.id}`));
        }
        return reason;
    });
}

/* =========================================================
   TAKING THE PAYMENT
   beginPaypalCapture()   before the money moves: is the slot still theirs?
   endPaypalCapture()     PayPal didn't take it: the checkout is open again.
   settlePaypalPayment()  the money moved: approve the booking or give it back.
   capture-order.js uses the three; webhook.js only the last one.
   ========================================================= */

async function lockRefsOf(reservation) {
    const { slotMinutes } = await getConfig();
    const start = hm(reservation.time);
    const end = start + Number(reservation.duration) * 60;
    return (reservation.rigs || []).flatMap((rig) =>
        slotIds(reservation.date, start, end, slotMinutes, rig.id)
            .map((id) => adminDb.doc(`reservationLocks/${id}`)));
}

// Too late to be worth a payment. The checkout's 15 minutes of grace cover
// someone who pays at the counter as their session begins.
function hasStarted(reservation) {
    const now = localParts();
    return reservation.date < now.date
        || (reservation.date === now.date && hm(reservation.time) + CHECKOUT_TTL_MINUTES <= now.minutes);
}

/*
 * Reads (only reads) whether the reservation can have its slots. free: nobody
 * else holds them. own: its locks. replace: other unpaid checkouts of the same
 * customer on those slots, to cancel.
 */
async function slotState(transaction, reservationId, reservation, lockRefs) {
    const locks = lockRefs.length ? await transaction.getAll(...lockRefs) : [];
    const isOwn = (lock) => lock.exists && lock.data()?.reservationId === reservationId;
    const { blocking, ownPendingIds } = await findBlockingLocks(
        locks.filter((lock) => !isOwn(lock)),
        { getAll: (...refs) => transaction.getAll(...refs), uid: reservation.uid }
    );
    return { free: blocking.length === 0, own: locks.filter(isOwn), replace: ownPendingIds };
}

const cancelledFields = () => ({
    status: 'cancelled',
    'confirmation.status': 'cancelled',
    updatedAt: FieldValue.serverTimestamp()
});

function takeSlots(transaction, reservationId, reservation, lockRefs, replace, lock) {
    for (const id of replace) {
        transaction.update(adminDb.doc(`reservations/${id}`), { ...cancelledFields(), 'payment.status': 'cancelled' });
    }
    for (const ref of lockRefs) {
        transaction.set(ref, {
            reservationId,
            uid: reservation.uid,
            ...lock,
            createdAt: FieldValue.serverTimestamp()
        });
    }
}

/*
 * After the checkout's 15 minutes anyone else can book the slot, and PayPal's
 * window can still be open. Checks that nobody did, holds the slot again and
 * marks the reservation as being paid. orderID is stored now so the webhook
 * finds this reservation even when the order is an adopted one.
 */
export async function beginPaypalCapture(reservationRef, orderID) {
    const before = (await reservationRef.get()).data();
    const lockRefs = await lockRefsOf(before);

    const taken = await adminDb.runTransaction(async (transaction) => {
        const reservation = (await transaction.get(reservationRef)).data();
        if (reservation?.status !== 'payment_pending') {
            throw bad(`La reserva ya está ${reservation?.status || 'eliminada'}.`, 409);
        }
        const { free, own, replace } = await slotState(transaction, reservationRef.id, reservation, lockRefs);

        if (!free || hasStarted(reservation)) {
            transaction.update(reservationRef, { ...cancelledFields(), 'payment.status': 'cancelled' });
            for (const lock of own) transaction.delete(adminDb.doc(`reservationLocks/${lock.id}`));
            return true;
        }

        const holdUntil = Timestamp.fromMillis(Date.now() + CHECKOUT_TTL_MINUTES * 60_000);
        takeSlots(transaction, reservationRef.id, reservation, lockRefs, replace, { paymentPending: true, expiresAt: holdUntil });
        transaction.update(reservationRef, {
            'payment.capturingAtMs': Date.now(),
            'payment.paypalOrderId': orderID,
            paymentPendingExpiresAt: holdUntil,
            updatedAt: FieldValue.serverTimestamp()
        });
        return false;
    });

    if (taken) {
        throw bad(`Se acabó el tiempo para pagar (${CHECKOUT_TTL_MINUTES} minutos) y ese horario ya no está disponible. No se te cobró nada. Elegí otro horario.`, 409);
    }
}

export async function endPaypalCapture(reservationRef, storedOrderID) {
    await adminDb.runTransaction(async (transaction) => {
        const reservation = (await transaction.get(reservationRef)).data();
        // The webhook may have settled it already.
        if (reservation?.status !== 'payment_pending') return;
        transaction.update(reservationRef, {
            'payment.capturingAtMs': null,
            'payment.paypalOrderId': storedOrderID || null
        });
    });
}

/*
 * PayPal already took the money (capture COMPLETED). Every payment ends up as
 * an approved booking or refunded, whatever happened to the reservation
 * meanwhile (cancelled, expired, slot taken). Safe to call twice for the same
 * capture: the browser and the webhook both do.
 *
 * Returns { state, reservation }:
 *   'approved'       the booking is confirmed
 *   'refunded'       it couldn't be, and the money was sent back
 *   'refund_failed'  it couldn't be and PayPal refused the refund: it stays in
 *                    REEMBOLSOS in the panel, and in paypalFailures
 *   'cancelled'      paid before, and staff cancelled it since: nothing to do
 *   'review'         wrong amount, or a second payment for a paid booking: only
 *                    recorded in paypalFailures
 */
export async function settlePaypalPayment({ reservationRef, orderID, orderStatus = 'COMPLETED', capture, approvedBy, adopted = false }) {
    const before = (await reservationRef.get()).data();
    const lockRefs = await lockRefsOf(before);
    const sameCapture = adminDb.collection('reservations').where('payment.paypalCaptureId', '==', capture.id);

    const result = await adminDb.runTransaction(async (transaction) => {
        const settled = await transaction.get(sameCapture);
        if (!settled.empty) {
            const reservation = settled.docs[0].data();
            if (reservation.status === 'approved') return { state: 'approved', reservation };
            if (Number(reservation.payment?.refundedHNL || 0) > 0) return { state: 'refunded', reservation };
            // Only a refund this function started is retried (same request id,
            // so PayPal never pays twice). A booking staff cancelled is theirs.
            return { state: reservation.payment?.autoRefundPending ? 'refund' : 'cancelled', reservation, ref: settled.docs[0].id };
        }

        const reservation = (await transaction.get(reservationRef)).data();
        const paid = Number(capture.amount?.value || 0).toFixed(2);
        const expected = Number(reservation.payment?.amountUSD || 0).toFixed(2);
        if (capture.amount?.currency_code !== 'USD' || paid !== expected) {
            return { state: 'review', reason: `Monto distinto: se cobró ${paid} ${capture.amount?.currency_code}, se esperaba ${expected} USD`, reservation };
        }
        if (reservation.payment?.paypalCaptureId) {
            return { state: 'review', reason: `Segundo pago de una reserva ya pagada (captura ${capture.id})`, reservation };
        }

        const payment = {
            'payment.status': 'paid',
            'payment.paypalOrderStatus': orderStatus,
            'payment.paypalCaptureId': capture.id,
            // The order actually paid (differs from the stored one when adopted).
            'payment.paypalOrderId': orderID,
            'payment.capturingAtMs': null,
            ...(adopted ? { 'payment.adoptedFromEarlierOrder': true } : {}),
            'payment.paidAt': FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp()
        };

        const { free, own, replace } = await slotState(transaction, reservationRef.id, reservation, lockRefs);
        const bookable = ['payment_pending', 'payment_failed', 'cancelled', 'approved'].includes(reservation.status);

        if (!free || !bookable || hasStarted(reservation)) {
            transaction.update(reservationRef, {
                ...payment,
                'payment.autoRefundPending': true,
                ...(reservation.status === 'rejected' ? {} : cancelledFields())
            });
            for (const lock of own) transaction.delete(adminDb.doc(`reservationLocks/${lock.id}`));
            return { state: 'refund', reservation };
        }

        takeSlots(transaction, reservationRef.id, reservation, lockRefs, replace, {
            expiresAt: expiresAt(reservation.date, reservation.time)
        });
        transaction.update(reservationRef, {
            ...payment,
            status: 'approved',
            'confirmation.status': 'approved',
            'confirmation.approvedAt': FieldValue.serverTimestamp(),
            'confirmation.approvedBy': approvedBy,
            'confirmation.whatsapp.approvedStatus': 'pending',
            'confirmation.whatsapp.pdfStatus': 'pending'
        });
        return { state: 'approved', reservation };
    });

    if (result.state === 'refund') {
        const ref = result.ref ? adminDb.doc(`reservations/${result.ref}`) : reservationRef;
        result.state = await refundUnbookable(ref, result.reservation, capture);
    } else if (result.state === 'review') {
        console.error('[PAYPAL PAYMENT REVIEW]', reservationRef.id, result.reason);
        await recordPaypalFailure({
            uid: result.reservation.uid,
            stage: 'review-payment',
            message: result.reason,
            reservationId: reservationRef.id,
            details: { captureId: capture.id, orderID }
        });
    }
    return result;
}

async function refundUnbookable(reservationRef, reservation, capture) {
    const report = (stage, message) => recordPaypalFailure({
        uid: reservation.uid,
        stage,
        message,
        reservationId: reservationRef.id,
        details: { captureId: capture.id }
    });

    try {
        const refund = await paypalRequest(`/v2/payments/captures/${encodeURIComponent(capture.id)}/refund`, {
            method: 'POST',
            headers: { 'PayPal-Request-Id': `auto-refund-${capture.id}` },
            body: '{}'
        });
        if (!['COMPLETED', 'PENDING'].includes(refund?.status)) throw new Error('PayPal no aceptó el reembolso.');

        const amountHNL = Number(reservation.payment?.totalHNL ?? reservation.pricing?.total ?? 0);
        const amountUSD = refund.amount?.value || capture.amount.value;
        // Same fields as api/paypal/refund.js, so the panel shows it alike.
        await reservationRef.update({
            'payment.status': 'refunded',
            'payment.autoRefundPending': false,
            'payment.refundedHNL': amountHNL,
            'payment.refundedUSD': Number(amountUSD).toFixed(2),
            'payment.lastRefundId': refund.id,
            'payment.lastRefundStatus': refund.status,
            'payment.lastRefundAt': FieldValue.serverTimestamp(),
            'payment.refunds': [{
                id: refund.id,
                status: refund.status,
                amountHNL,
                amountUSD,
                currency: 'USD',
                createdBy: 'auto',
                createdAt: new Date().toISOString()
            }],
            updatedAt: FieldValue.serverTimestamp()
        });
        await report('auto-refund', 'Pago devuelto: el horario ya no estaba disponible.');
        return 'refunded';
    } catch (error) {
        console.error('[PAYPAL AUTO REFUND]', reservationRef.id, error);
        await report('auto-refund-failed', `No se pudo devolver el pago; hacelo desde REEMBOLSOS. ${error.message}`);
        return 'refund_failed';
    }
}

/*
 * Registro de fallas del pago con PayPal (colección paypalFailures, solo
 * el servidor escribe). Sirve para ver POR QUÉ no se pudo pagar: antes el
 * motivo solo quedaba en el navegador del cliente. Nunca rompe el flujo.
 */
export async function recordPaypalFailure({ uid = null, stage, message, status = null, reservationId = null, details = null }) {
    try {
        await adminDb.collection('paypalFailures').add({
            uid,
            stage: String(stage || 'unknown').slice(0, 40),
            message: String(message || '').slice(0, 500),
            status: Number.isFinite(Number(status)) ? Number(status) : null,
            reservationId,
            details: details || null,
            at: FieldValue.serverTimestamp()
        });
    } catch (error) {
        console.error('[PAYPAL FAILURE LOG]', error);
    }
}
