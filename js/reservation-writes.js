/*
 * Las dos escrituras de reservas del panel: crear una reserva manual y
 * guardar la edición de una existente.
 *
 * Reciben las funciones de Firestore por parámetro (`deps`) en vez de
 * importarlas: js/admin.js le pasa el SDK real, y los tests le pasan el
 * doble en memoria de tests/helpers/fake-firestore.mjs. Así la parte que
 * de verdad puede romper — revisar locks antes de escribir — se puede
 * probar sin un proyecto de Firebase.
 *
 * Toda escritura pasa por una transacción que revisa reservationLocks
 * primero, igual que api/reservations/create.js en el sitio público. Antes
 * las reservas manuales solo escribían el doc de `reservations`, sin
 * revisar ni dejar lock, y eso permitía reservar encima de un horario ya
 * tomado en silencio (el calendario del panel solo dibuja un punto por
 * celda).
 */
import {
    isLockSnapshotActive,
    lockExpiresAtDate,
    planManualReservation,
    planReservationEdit,
    reservationLockIds,
    slotTakenError
} from './reservation-logic.js';

/*
 * ¿Algún lock de estos tiene el horario tomado? Igual que findBlockingLocks()
 * de api/_lib/reservations.js en el sitio: el lock de una reserva pending o
 * approved bloquea hasta que la reserva se cancele o rechace, aunque su
 * expiresAt ya haya pasado (antes, el de una reserva pagada por PayPal
 * vencía a los 15 minutos y el de las demás a la hora de inicio, y se podía
 * reservar encima). El vencimiento solo cuenta para un checkout de PayPal
 * sin pagar o un lock sin reserva. Un lock que apunta a una reserva que ya
 * no existe o ya no está viva no bloquea. ownReservationId: la reserva que
 * se está editando (sus propios locks nunca la bloquean).
 */
async function slotTaken(transaction, deps, snapshots, ownReservationId = null) {
    const { db, doc } = deps;
    const statusById = new Map();
    for (const snapshot of snapshots) {
        if (!snapshot.exists()) continue;
        const reservationId = snapshot.data()?.reservationId;
        if (!reservationId) {
            if (isLockSnapshotActive(snapshot)) return true;
            continue;
        }
        if (reservationId === ownReservationId) continue;
        if (!statusById.has(reservationId)) {
            const reservation = await transaction.get(doc(db, 'reservations', reservationId));
            statusById.set(reservationId, reservation.exists() ? reservation.data()?.status : null);
        }
        const status = statusById.get(reservationId);
        if (status === 'pending' || status === 'approved') return true;
        if (status === 'payment_pending' && isLockSnapshotActive(snapshot)) return true;
    }
    return false;
}

export async function createManualReservation(deps, input) {
    const {
        db,
        doc,
        collection,
        runTransaction,
        serverTimestamp,
        timestampFromDate
    } = deps;

    const {
        date,
        time,
        duration,
        selectedRigs,
        customer,
        paymentMethod,
        status,
        code,
        uid,
        adminEmail = null,
        pricing,
        // Cuenta del cliente elegida en NUEVA RESERVA (null = sin cuenta).
        customerUid = null,
        membershipTier = null,
        // Campos de más: { walkIn, paid } de un contador sin reserva.
        extra = {}
    } = input;

    const { lockIds, reservationRigs } = planManualReservation({
        date,
        time,
        duration,
        selectedRigs
    });

    const reservationRef = doc(collection(db, 'reservations'));

    const lockRefs = lockIds.map((id) => doc(db, 'reservationLocks', id));

    await runTransaction(db, async (transaction) => {
        const snapshots = await Promise.all(
            lockRefs.map((ref) => transaction.get(ref))
        );

        if (await slotTaken(transaction, deps, snapshots)) {
            throw slotTakenError();
        }

        for (const lockRef of lockRefs) {
            transaction.set(lockRef, {
                reservationId: reservationRef.id,
                createdBy: uid,
                expiresAt: timestampFromDate(lockExpiresAtDate(date, time)),
                createdAt: serverTimestamp()
            });
        }

        transaction.set(reservationRef, {
            code,
            source: 'admin',

            // Si el admin eligió una cuenta registrada, la reserva queda a
            // su nombre: la ve en MIS RESERVAS, cuenta para su reputación,
            // sus horas gratis y sus Inercia Coins. Si no, sin cuenta.
            uid: customerUid || null,
            membershipTierAtBooking: membershipTier || null,

            customer: {
                name: customer.name,
                email: customer.email || null,
                phone: customer.phone || null
            },

            date,
            time,
            duration,
            rigs: reservationRigs,

            // El bloque de js/pricing-engine.js (quoteReservation), tal cual.
            pricing,

            payment: { method: paymentMethod },

            status,

            confirmation: {
                status,
                approvedAt: status === 'approved' ? serverTimestamp() : null,
                approvedBy: status === 'approved' ? uid : null,
                approvedByEmail: status === 'approved' ? adminEmail : null
            },

            ...extra,

            createdBy: uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
    });

    return { id: reservationRef.id, lockIds, reservationRigs };
}

export async function saveReservationEdit(deps, input) {
    const {
        db,
        doc,
        runTransaction,
        serverTimestamp,
        timestampFromDate
    } = deps;

    const {
        reservation,
        currentRigIds,
        date,
        time,
        duration,
        selectedRigs,
        paymentMethod,
        pricing,
        uid,
        // Opcional: { set, remove } de planCustomerUpdate() (nombre/teléfono/correo).
        customerUpdate = null
    } = input;

    const { idsToRelease, idsToCheck, reservationRigs, keepsFreed } = planReservationEdit({
        reservation,
        currentRigIds,
        date,
        time,
        duration,
        selectedRigs
    });

    await runTransaction(db, async (transaction) => {
        const checkRefs = idsToCheck.map(
            (id) => doc(db, 'reservationLocks', id)
        );

        const snapshots = await Promise.all(
            checkRefs.map((ref) => transaction.get(ref))
        );

        if (await slotTaken(transaction, deps, snapshots, reservation.id)) {
            throw slotTakenError();
        }

        // Se lee de nuevo: el pago pudo cambiar con el formulario abierto.
        const reservationRef = doc(db, 'reservations', reservation.id);
        const { payment: savedPayment } = (await transaction.get(reservationRef)).data() || {};

        for (const id of idsToRelease) {
            transaction.delete(doc(db, 'reservationLocks', id));
        }

        for (const id of idsToCheck) {
            transaction.set(doc(db, 'reservationLocks', id), {
                reservationId: reservation.id,
                createdBy: uid,
                expiresAt: timestampFromDate(lockExpiresAtDate(date, time)),
                createdAt: serverTimestamp()
            });
        }

        const customerFields = { ...(customerUpdate?.set || {}) };
        for (const path of customerUpdate?.remove || []) {
            customerFields[path] = deps.deleteField();
        }

        transaction.update(reservationRef, {
            date,
            time,
            duration,
            rigs: reservationRigs,
            pricing,
            // Solo cambia el método. El resto del pago (captura de PayPal,
            // total cobrado, reembolsos) se conserva: sin eso la reserva
            // desaparecía de REEMBOLSOS.
            payment: {
                ...(savedPayment && typeof savedPayment === 'object' ? savedPayment : {}),
                method: paymentMethod
            },
            ...(reservation.freedFrom && !keepsFreed && { freedFrom: deps.deleteField() }),
            ...customerFields,
            updatedAt: serverTimestamp()
        });
    });

    return { idsToRelease, idsToCheck, reservationRigs };
}

/*
 * ELIMINAR: libera los horarios de la reserva (sus reservationLocks) y la
 * borra, todo en una transacción. Solo se borran los locks que son de ESTA
 * reserva (un lock del mismo horario de otra reserva no se toca).
 *
 * mode "delete" la borra del todo; mode "cancel" la deja como CANCELADA
 * (para cuando las reglas de Firestore no permiten borrar reservas, o una
 * cancelación pedida por el cliente); mode "reject" la deja RECHAZADA con
 * su motivo. En todos el horario queda libre para volver a reservar.
 */
export async function deleteReservation(deps, { reservation, rigIds = [], uid, mode = 'delete', reason = null }) {
    const { db, doc, runTransaction, serverTimestamp } = deps;
    const lockIds = new Set(reservationLockIds(reservation, rigIds));
    // Locks que no salen del cálculo (reservas viejas, rigs renombrados):
    // también se buscan por reservationId, si el SDK está disponible.
    if (deps.getDocs && deps.query && deps.where && deps.collection) {
        const snap = await deps.getDocs(
            deps.query(deps.collection(db, 'reservationLocks'), deps.where('reservationId', '==', reservation.id))
        );
        snap.docs.forEach((d) => lockIds.add(d.id));
    }
    const lockRefs = [...lockIds].map((id) => doc(db, 'reservationLocks', id));

    let released = 0;

    await runTransaction(db, async (transaction) => {
        const snapshots = await Promise.all(lockRefs.map((ref) => transaction.get(ref)));

        snapshots.forEach((snapshot, index) => {
            if (snapshot.exists() && snapshot.data()?.reservationId === reservation.id) {
                transaction.delete(lockRefs[index]);
                released += 1;
            }
        });

        const reservationRef = doc(db, 'reservations', reservation.id);

        if (mode === 'delete') {
            transaction.delete(reservationRef);
        } else if (mode === 'reject') {
            transaction.update(reservationRef, {
                status: 'rejected',
                'confirmation.status': 'rejected',
                'confirmation.rejectedAt': serverTimestamp(),
                'confirmation.rejectedBy': uid,
                'confirmation.rejectionReason': reason || null,
                updatedAt: serverTimestamp()
            });
        } else {
            transaction.update(reservationRef, {
                status: 'cancelled',
                'confirmation.status': 'cancelled',
                'confirmation.cancelledAt': serverTimestamp(),
                'confirmation.cancelledBy': uid,
                updatedAt: serverTimestamp()
            });
        }
    });

    return { released };
}

/*
 * Lo que se escribe al APROBAR una reserva (una sola o APROBAR PENDIENTES):
 * un solo lugar para que las dos no se desfasen.
 */
export function approvalUpdate({ uid, email = null, serverTimestamp }) {
    return {
        status: 'approved',
        'confirmation.status': 'approved',
        'confirmation.approvedAt': serverTimestamp(),
        'confirmation.approvedBy': uid,
        'confirmation.approvedByEmail': email,
        updatedAt: serverTimestamp()
    };
}
