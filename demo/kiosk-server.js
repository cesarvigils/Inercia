/*
 * Demo: en lugar del servidor del kiosco. Decide qué pasa con cada tarjeta y
 * lo guarda en los datos inventados, que el panel lee en vivo desde otra
 * pestaña. En el servidor de verdad el PIN se guarda cifrado y nunca viaja
 * al panel; acá es un dato inventado de este navegador.
 */
import { addDoc, collection, deleteField, doc, getDoc, getDocs, setDoc, Timestamp, updateDoc } from './firebase/firestore.js';
import { afterWrongPin, bookingToday, firstName, isSameVisit, last4, lockedUntil, minutesNow, nextStaffMove, pinProblem } from '../js/access-logic.js';
import { freeHoursUsed, monthOf, perksFor } from '../js/membership-perks.js';
import { membershipState } from '../js/membership-admin.js';
import { hasArrived } from '../js/user-reputation.js';
import { todayIn } from '../js/format.js';

const db = {};
export const network = { online: true };

const get = async (name, id) => { const s = await getDoc(doc(db, name, id)); return s.exists() ? s.data() : null; };
const all = async (name) => (await getDocs(collection(db, name))).docs.map((d) => ({ id: d.id, ...d.data() }));
const requireNetwork = () => { if (!network.online) throw Object.assign(new Error('offline'), { offline: true }); };
const alertPanel = (type, { person = null, uid = null, code, at }) =>
    addDoc(collection(db, 'accessAlerts'), { type, uid, name: person?.name || '', last4: last4(code), at: Timestamp.fromMillis(at), seen: false });

async function holder(code) {
    const card = await get('accessCards', code);
    const person = card && (await get('accessPeople', card.uid));
    return { card, person, uid: card?.uid };
}

async function clientTap(uid, person, code, { at, offline }) {
    const [reservations, visits, membership, coinSettings, coins] = await Promise.all([
        all('reservations'), all('accessVisits'), get('memberships', uid), get('settings', 'coins'), get('coinBalances', uid)
    ]);
    const booking = bookingToday(reservations, uid, at);
    if (booking && !hasArrived(booking.reservation)) {
        await updateDoc(doc(db, 'reservations', booking.reservation.id), { arrivedAt: Timestamp.fromMillis(at), arrivedVia: 'card' });
    }
    if (!isSameVisit(visits.filter((v) => v.uid === uid), at)) {
        await addDoc(collection(db, 'accessVisits'), { uid, name: person.name, at: Timestamp.fromMillis(at), source: offline ? 'offline' : 'card', reservationId: booking?.reservation.id || null });
    }
    // Sin membresía vigente se lo recibe como a cualquier cliente.
    const member = membershipState(membership, at);
    const perks = member.active ? perksFor(member.tier) : null;
    const used = perks ? freeHoursUsed(reservations.filter((r) => r.uid === uid), monthOf(todayIn(new Date(at)))) : 0;
    return {
        kind: 'client',
        name: firstName(person.name),
        photo: person.photo || '',
        booking: booking && { time: booking.reservation.time, startsIn: booking.startsIn, rigs: booking.reservation.rigs.map((r) => r.name), pending: booking.reservation.status === 'pending' },
        membership: perks && { tier: member.tier, until: member.until, hoursLeft: Math.max(0, perks.freeHoursPerMonth - used) },
        coins: coinSettings?.enabled ? coins?.balance || 0 : null
    };
}

/* Una tarjeta. Los clientes quedan registrados; al equipo le falta el PIN. */
export async function tap({ code, at = Date.now(), offline = false }) {
    requireNetwork();
    const { card, person, uid } = await holder(code);
    if (!card || !person) {
        await alertPanel('unknownCard', { code, at });
        return { kind: 'unknown' };
    }
    if (card.status !== 'active') {
        await alertPanel('blockedCard', { person, uid, code, at });
        return { kind: 'blocked' };
    }
    if (person.kind === 'client') return clientTap(uid, person, code, { at, offline });
    if (offline) await alertPanel('offlineRejected', { person, uid, code, at });
    const until = lockedUntil(await get('accessPins', uid), at);
    return { kind: 'staff', name: firstName(person.name), photo: person.photo || '', hasPin: person.pinSet === true, lockedUntil: until };
}

export async function createPin({ code, pin }) {
    requireNetwork();
    const { card, person, uid } = await holder(code);
    if (card?.status !== 'active' || person?.kind !== 'staff' || person.pinSet) return { ok: false };
    if (pinProblem(pin)) return { ok: false, problem: pinProblem(pin) };
    await setDoc(doc(db, 'accessPins', uid), { pin });
    await updateDoc(doc(db, 'accessPeople', uid), { pinSet: true });
    return enterPin({ code, pin });
}

/* El PIN del equipo: si está bien, marca la entrada o la salida. */
export async function enterPin({ code, pin, at = Date.now(), offline = false }) {
    requireNetwork();
    const { card, person, uid } = await holder(code);
    if (card?.status !== 'active' || person?.kind !== 'staff') {
        if (offline) await alertPanel('offlineRejected', { person, uid, code, at });
        return { ok: false, gone: true };
    }
    const saved = await get('accessPins', uid);
    if (offline ? saved?.pin !== pin : lockedUntil(saved, at)) {
        if (!offline) return { ok: false, lockedUntil: lockedUntil(saved, at) };
        await alertPanel('offlinePin', { person, uid, code, at });
        return { ok: false };
    }
    if (saved?.pin !== pin) {
        const { left, ...next } = afterWrongPin(saved, at);
        await updateDoc(doc(db, 'accessPins', uid), next);
        if (next.lockedUntil) await alertPanel('pinLocked', { person, uid, code, at });
        return { ok: false, left, lockedUntil: next.lockedUntil };
    }
    if (saved.tries) await updateDoc(doc(db, 'accessPins', uid), { tries: deleteField() });

    const move = nextStaffMove((await all('accessShifts')).filter((s) => s.uid === uid), at);
    const source = offline ? 'offline' : 'card';
    const when = Timestamp.fromMillis(at);
    if (move.type === 'in') await addDoc(collection(db, 'accessShifts'), { uid, name: person.name, inAt: when, outAt: null, inSource: source, outSource: null, corrections: [] });
    if (move.type === 'out') await updateDoc(doc(db, 'accessShifts', move.shift.id), { outAt: when, outSource: source });
    return { ok: true, name: firstName(person.name), photo: person.photo || '', move: move.type, last: move.last };
}

/* Lo único que el kiosco guarda para cuando no hay internet: el primer nombre. */
export async function names() {
    requireNetwork();
    const people = new Map((await all('accessPeople')).map((p) => [p.id, p]));
    return Object.fromEntries((await all('accessCards')).filter((c) => c.status === 'active' && people.has(c.uid)).map((c) => {
        const p = people.get(c.uid);
        return [c.id, { name: firstName(p.name), staff: p.kind === 'staff', hasPin: p.pinSet === true }];
    }));
}

/* Siempre hay una reserva por venir para probar la llegada. */
export async function prepareDemo() {
    const now = Date.now();
    if (bookingToday(await all('reservations'), 'cliente-0', now)) return;
    const hour = Math.min(23, Math.floor(minutesNow(now) / 60) + 1);
    const person = await get('users', 'cliente-0');
    await setDoc(doc(db, 'reservations', 'demo-llegada'), {
        uid: 'cliente-0', code: 'IN-DEMO-9001', customer: { name: person.name, email: person.email, phone: person.phoneNumber },
        date: todayIn(), time: `${String(hour).padStart(2, '0')}:00`, duration: 1, status: 'approved',
        rigs: [{ id: 'std-3', name: 'Simulador 3', type: 'standard', number: 3 }],
        pricing: { subtotal: 200, discount: 0, total: 200 }, payment: { method: 'efectivo' }, confirmation: { status: 'approved' },
        createdAt: Timestamp.now(), updatedAt: Timestamp.now()
    });
}
