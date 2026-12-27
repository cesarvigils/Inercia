/*
 * Escrituras de los contadores. Reciben Firestore por parámetro, como
 * reservation-writes.js, para probarlas con tests/helpers/fake-firestore.mjs.
 */
import { minutesToTime, todayIn } from "./format.js";
import { LOCK_SLOT_MINUTES, bookedWindow, hm, slotIds } from "./reservation-logic.js";
import { isRunning, reservationGone, timeOf } from "./use-logic.js";

export function rigBusyError(name) {
    return Object.assign(new Error(`${name} ya tiene un contador corriendo.`), { code: "rig-busy", userFacing: true });
}

/*
 * Los rigUse de estos simuladores. Falla si otro contador sigue abierto en uno,
 * salvo que su reserva ya no exista: ese quedó colgado (`stale`) y se cierra.
 */
async function readUse(tx, { db, doc }, rigs, ownId = null) {
    const refs = rigs.map((rig) => doc(db, "rigUse", rig.id));
    const snapshots = await Promise.all(refs.map((ref) => tx.get(ref)));
    const stale = new Map();
    for (const [i, snapshot] of snapshots.entries()) {
        const sessionId = snapshot.exists() ? snapshot.data().sessionId : null;
        if (!sessionId || sessionId === ownId) continue;
        const ref = doc(db, "sessions", sessionId);
        const other = (await tx.get(ref)).data();
        if (!isRunning(other)) continue;
        const reservation = other.reservationId ? await tx.get(doc(db, "reservations", other.reservationId)) : null;
        if (!reservation || !reservationGone(reservation.data())) throw rigBusyError(rigs[i].name);
        stale.set(sessionId, ref);
    }
    return { refs, stale: [...stale.values()] };
}

export async function startSession(deps, { rigs, startedAt, minutes, customerName, reservation = null, walkIn = false, user }) {
    const { db, doc, collection, runTransaction, serverTimestamp, timestampFromDate } = deps;
    const ref = doc(collection(db, "sessions"));
    await runTransaction(db, async (tx) => {
        const { refs, stale } = await readUse(tx, deps, rigs);
        stale.forEach((old) => tx.update(old, { endedAt: serverTimestamp(), endedBy: user.uid, voided: true }));
        refs.forEach((use) => tx.set(use, { sessionId: ref.id, at: serverTimestamp() }));
        tx.set(ref, {
            rigs,
            date: todayIn(startedAt),
            startedAt: timestampFromDate(startedAt),
            endedAt: null,
            minutes,
            customerName,
            reservationId: reservation?.id || null,
            reservationCode: reservation?.code || null,
            walkIn,
            startedBy: user.uid,
            startedByEmail: user.email || null,
            createdAt: serverTimestamp()
        });
    });
    return ref.id;
}

/* Desde qué media hora queda libre lo que sobró de la reserva (null = no sobró). */
function freedMinutes(reservation, endedAt) {
    if (!reservation?.time || reservation.date !== todayIn(endedAt)) return null;
    const [start, end] = bookedWindow(reservation);
    const from = Math.max(start, Math.ceil(hm(timeOf(endedAt)) / LOCK_SLOT_MINUTES) * LOCK_SLOT_MINUTES);
    return from < end ? { from, end } : null;
}

/*
 * TERMINAR, o borrar uno que se empezó por error (voided). Si terminó antes
 * de lo reservado, lo que sobra se libera: el simulador se puede volver a
 * usar y el sitio lo vuelve a vender.
 */
export async function endSession(deps, { session, endedAt, voided = false, user }) {
    const { db, doc, runTransaction, timestampFromDate } = deps;
    let ended = false;
    await runTransaction(db, async (tx) => {
        ended = false;
        const ref = doc(db, "sessions", session.id);
        const current = (await tx.get(ref)).data();
        const uses = session.rigs.map((rig) => doc(db, "rigUse", rig.id));
        const snapshots = await Promise.all(uses.map((use) => tx.get(use)));
        const reservationRef = current?.reservationId && !voided ? doc(db, "reservations", current.reservationId) : null;
        const reservation = reservationRef ? (await tx.get(reservationRef)).data() : null;
        const freed = freedMinutes(reservation, endedAt);
        const locks = freed ? session.rigs.flatMap((rig) => slotIds(reservation.date, freed.from, freed.end, rig.id)).map((id) => doc(db, "reservationLocks", id)) : [];
        const held = await Promise.all(locks.map((lock) => tx.get(lock)));
        if (!current || !isRunning(current)) return;
        held.forEach((snapshot, i) => {
            if (snapshot.exists() && snapshot.data().reservationId === current.reservationId) tx.delete(locks[i]);
        });
        if (freed) tx.update(reservationRef, { freedFrom: minutesToTime(freed.from) });
        snapshots.forEach((snapshot, i) => {
            if (snapshot.exists() && snapshot.data().sessionId === session.id) tx.delete(uses[i]);
        });
        tx.update(ref, {
            endedAt: timestampFromDate(endedAt),
            endedBy: user.uid,
            endedByEmail: user.email || null,
            ...(voided && { voided: true })
        });
        ended = true;
    });
    return ended;
}

/* Cambiaron de simulador con el contador corriendo (EDITAR la reserva). */
export async function moveSession(deps, { session, rigs }) {
    const { db, doc, runTransaction, serverTimestamp } = deps;
    await runTransaction(db, async (tx) => {
        const { refs, stale } = await readUse(tx, deps, rigs, session.id);
        stale.forEach((old) => tx.update(old, { endedAt: serverTimestamp(), voided: true }));
        session.rigs.filter((old) => !rigs.some((rig) => rig.id === old.id)).forEach((old) => tx.delete(doc(db, "rigUse", old.id)));
        refs.forEach((use) => tx.set(use, { sessionId: session.id, at: serverTimestamp() }));
        tx.update(doc(db, "sessions", session.id), { rigs });
    });
}
