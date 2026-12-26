/*
 * api/_lib/change-requests.js
 *
 * SOLICITUDES DE CAMBIO: el cliente pide, desde MIS RESERVAS, cambiar la
 * fecha / hora de una reserva o cancelarla. NO cambia nada por sí sola: queda
 * pendiente hasta que un admin la aprueba o la rechaza en el panel (que al
 * aprobar usa su propio EDITAR / cancelar, con sus revisiones de horario).
 *
 *   changeRequests/{id} = {
 *     uid, reservationId, reservationCode,
 *     type: 'reschedule' | 'cancel',
 *     requested: { date, time } | null,      // solo en reschedule
 *     note,                                  // lo que escribió el cliente
 *     current: { date, time, duration },     // la reserva al pedir
 *     customer: { name, phoneNumber, email },
 *     status: 'pending' | 'approved' | 'rejected',
 *     createdAt, resolvedAt, resolvedBy, adminNote
 *   }
 *
 * La reserva guarda un resumen en reservation.changeRequest
 * ({ id, type, status, requested, createdAt, adminNote }) para que MIS
 * RESERVAS lo muestre sin otra consulta.
 */

import { adminDb } from './firebase-admin.js';
import {
    addDays, assertSlotStart, bad, findOverlappingLockdown, getActiveLockdowns, getActiveRigs, getConfig,
    getLockedSlotIds, hm, isRealDate, localParts, minutesToTime, slotIds
} from './reservations.js';
import { formatHourRange, hoursOn } from '../../lib/time.js';

export const CHANGE_TYPES = Object.freeze(['reschedule', 'cancel']);
export const CHANGEABLE_STATUSES = Object.freeze(['pending', 'approved']);
export const NOTE_MAX = 300;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function startsAt(reservation) {
    return `${reservation.date} ${reservation.time || '00:00'}`;
}

/*
 * Revisa el pedido contra la reserva y los horarios. Devuelve el pedido
 * limpio ({ type, requested, note }) o lanza un error con mensaje para el
 * cliente. now: { date, minutes } en hora de Honduras.
 */
export function validateChangeRequest(body, reservation, { uid, now, config }) {
    if (!reservation || reservation.uid !== uid) {
        throw bad('No encontramos esa reserva.', 404);
    }

    if (!CHANGEABLE_STATUSES.includes(reservation.status)) {
        throw bad('Esa reserva ya no se puede cambiar.', 409);
    }

    const nowKey = `${now.date} ${String(Math.floor(now.minutes / 60)).padStart(2, '0')}:${String(now.minutes % 60).padStart(2, '0')}`;
    if (startsAt(reservation) <= nowKey) {
        throw bad('Esa reserva ya empezó o ya pasó.', 409);
    }

    if (reservation.changeRequest?.status === 'pending') {
        throw bad('Ya tenés una solicitud en revisión para esta reserva.', 409);
    }

    const type = String(body?.type || '');
    if (!CHANGE_TYPES.includes(type)) {
        throw bad('Elegí si querés cambiar la fecha u hora, o cancelar.');
    }

    const note = String(body?.note ?? '').trim().slice(0, NOTE_MAX);

    if (type === 'cancel') {
        return { type, requested: null, note };
    }

    const date = String(body?.date || '');
    const time = String(body?.time || '');
    if (!isRealDate(date) || !TIME_RE.test(time)) {
        throw bad('Elegí la fecha y la hora nuevas.');
    }

    // Mismas fechas que ofrece la página de reservas (validateWhen): hoy y
    // los siguientes bookingWindowDays - 1 días. Antes se aceptaba un día más.
    const lastDay = addDays(now.date, (Number(config.bookingWindowDays) || 10) - 1);
    if (date < now.date || date > lastDay) {
        throw bad('Esa fecha está fuera de las fechas que se pueden reservar.');
    }

    const hours = hoursOn(config, date);
    if (!hours) {
        throw bad('Ese día estamos cerrados.');
    }

    const duration = Number(reservation.duration) || 1;
    const start = hm(time);
    if (start < hm(hours[0]) || start + duration * 60 > hm(hours[1])) {
        throw bad(`Ese día abrimos de ${formatHourRange(hours[0], hours[1]).replace(' – ', ' a ')}: la sesión tiene que entrar en ese horario.`);
    }

    assertSlotStart(start, hours, { slotMinutes: Number(config.slotMinutes) || 30 });
    if (date === now.date && start <= now.minutes) {
        throw bad('Esa hora ya pasó.');
    }

    if (date === reservation.date && time === reservation.time) {
        throw bad('Es la misma fecha y hora que ya tenés.');
    }

    return { type, requested: { date, time }, note };
}

/*
 * ¿Hay lugar para esta reserva en ese horario? Tienen que quedar libres
 * tantos simuladores de cada tipo como los que reservó (no los mismos: el
 * panel puede cambiarlos). Su propio horario actual no cuenta como ocupado.
 */
async function freeStarts(reservation, date, starts, config) {
    const [rigs, lockdowns, locked] = await Promise.all([getActiveRigs(), getActiveLockdowns(date), getLockedSlotIds(date)]);
    const duration = (Number(reservation.duration) || 1) * 60;
    const slot = Number(config.slotMinutes) || 30;
    const booked = Array.isArray(reservation.rigs) ? reservation.rigs : [];

    const own = new Set();
    if (reservation.date === date && reservation.time) {
        const start = hm(reservation.time);
        booked.forEach((rig) => slotIds(date, start, start + duration, slot, rig.id).forEach((id) => own.add(id)));
    }

    const needed = {};
    booked.forEach((rig) => { needed[rig.type] = (needed[rig.type] || 0) + 1; });

    return starts.filter((start) => {
        if (findOverlappingLockdown(lockdowns, start, start + duration)) return false;
        const free = rigs.filter((rig) =>
            slotIds(date, start, start + duration, slot, rig.id).every((id) => own.has(id) || !locked.has(id)));
        return booked.length
            ? Object.entries(needed).every(([type, count]) => free.filter((rig) => rig.type === type).length >= count)
            : free.length > 0;
    });
}

/*
 * Los días y horas LIBRES a los que se puede pasar esta reserva, para el
 * formulario de MIS RESERVAS: [{ date, times: ['16:00', ...], closed }].
 */
export async function changeOptions(user, reservationId, { now = new Date() } = {}) {
    const id = String(reservationId || '');
    if (!id || id.includes('/')) throw bad('No encontramos esa reserva.', 404);

    const [config, snapshot] = await Promise.all([getConfig(), adminDb.doc(`reservations/${id}`).get()]);
    const reservation = snapshot.exists ? snapshot.data() : null;
    if (!reservation || reservation.uid !== user.uid) throw bad('No encontramos esa reserva.', 404);

    const local = localParts(now);
    const duration = (Number(reservation.duration) || 1) * 60;
    const days = Number(config.bookingWindowDays) || 10;

    return Promise.all(Array.from({ length: days }, async (_value, offset) => {
        const date = addDays(local.date, offset);
        const hours = hoursOn(config, date);
        if (!hours) return { date, times: [], closed: true };

        const starts = [];
        for (let start = hm(hours[0]); start + duration <= hm(hours[1]); start += 60) {
            if (offset === 0 && start <= local.minutes) continue;
            if (date === reservation.date && minutesToTime(start) === reservation.time) continue;
            starts.push(start);
        }
        return { date, times: (await freeStarts(reservation, date, starts, config)).map(minutesToTime), closed: false };
    }));
}

export async function createChangeRequest(user, body, { now = new Date() } = {}) {
    const reservationId = String(body?.reservationId || '');
    if (!reservationId || reservationId.includes('/')) {
        throw bad('No encontramos esa reserva.', 404);
    }

    const config = await getConfig();
    const local = localParts(now);
    const reservationRef = adminDb.doc(`reservations/${reservationId}`);
    const requestRef = adminDb.collection('changeRequests').doc();

    // Que haya lugar se mira antes, fuera de la transacción: es un pedido, no
    // aparta nada, y el panel vuelve a revisar al aprobar.
    const before = await reservationRef.get();
    const asked = validateChangeRequest(body, before.exists ? before.data() : null, { uid: user.uid, now: local, config });
    if (asked.requested && !(await freeStarts(before.data(), asked.requested.date, [hm(asked.requested.time)], config)).length) {
        throw bad('Ese horario ya no está libre. Elegí otro.', 409);
    }

    return adminDb.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(reservationRef);
        const reservation = snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;

        const clean = validateChangeRequest(body, reservation, { uid: user.uid, now: local, config });
        const customer = reservation.customer || {};

        transaction.create(requestRef, {
            uid: user.uid,
            reservationId,
            reservationCode: reservation.code || null,
            type: clean.type,
            requested: clean.requested,
            note: clean.note,
            current: {
                date: reservation.date,
                time: reservation.time,
                duration: Number(reservation.duration) || 1
            },
            customer: {
                name: customer.name || null,
                phoneNumber: customer.phoneNumber || customer.phone || null,
                email: customer.email || null
            },
            status: 'pending',
            createdAt: now,
            resolvedAt: null,
            resolvedBy: null,
            adminNote: null
        });

        transaction.update(reservationRef, {
            changeRequest: {
                id: requestRef.id,
                type: clean.type,
                status: 'pending',
                requested: clean.requested,
                createdAt: now,
                adminNote: null
            }
        });

        return { id: requestRef.id, type: clean.type, requested: clean.requested, status: 'pending' };
    });
}
