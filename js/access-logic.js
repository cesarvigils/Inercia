/*
 * ACCESOS: reglas puras (sin DOM ni Firebase) de las tarjetas, los turnos
 * del equipo y las visitas de clientes. Las usan el kiosco (js/kiosk.js), el
 * panel (js/access-view.js) y el servidor que registra cada tarjeta.
 *
 *   accessPeople/{uid}  { kind: 'staff'|'client', name, photo, cardCode, pinSet }
 *   accessCards/{code}  { uid, status: 'active'|'blocked', linkedAt }
 *   accessShifts/{id}   { uid, name, inAt, outAt, inSource, outSource, corrections }
 *   accessVisits/{id}   { uid, name, at, source, reservationId }
 *   accessAlerts/{id}   { type, uid, name, last4, at, seen }
 */

import { TIME_ZONE, todayIn } from './format.js';

export const PIN_LENGTH = 4;
export const MAX_PIN_TRIES = 5;
export const PIN_LOCK_MS = 5 * 60 * 1000;
// Una segunda pasada en el mismo minuto no cuenta.
export const REPEAT_MS = 60 * 1000;
// Volver a pasar la tarjeta dentro de la hora es la misma visita.
export const SAME_VISIT_MS = 60 * 60 * 1000;
// El día del local termina a las 5 AM: cerrar pasada la medianoche es el mismo turno.
const DAY_START_MS = 5 * 60 * 60 * 1000;

export const ms = (value) => (value == null ? null : typeof value.toMillis === 'function' ? value.toMillis() : new Date(value).getTime());

/* ---------- tarjeta ---------- */

/* Lo que escribe el lector ("0012345678"), o null si no es una tarjeta. */
export function cardCode(text) {
    const code = String(text ?? '').trim();
    return /^\d{10}$/.test(code) ? code : null;
}

export const last4 = (code) => String(code || '').slice(-4);

/*
 * El lector es un teclado: escribe 10 dígitos muy rápido y Enter. `push`
 * recibe cada tecla; `gapMs` separa una lectura de teclas sueltas.
 */
export function createScanner(onCode, { gapMs = 250 } = {}) {
    let buffer = '';
    let lastAt = 0;
    return {
        push(key, at) {
            if (at - lastAt > gapMs) buffer = '';
            lastAt = at;
            if (key === 'Enter') {
                const code = cardCode(buffer);
                buffer = '';
                if (code) onCode(code);
                return Boolean(code);
            }
            if (/^\d$/.test(key)) buffer = (buffer + key).slice(-20);
            return false;
        }
    };
}

/* ---------- PIN ---------- */

/* Por qué no sirve un PIN nuevo ('' si sirve). */
export function pinProblem(pin) {
    if (!new RegExp(`^\\d{${PIN_LENGTH}}$`).test(String(pin))) return `El PIN tiene ${PIN_LENGTH} números.`;
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) return 'Ese PIN es muy fácil de adivinar. Elegí otro.';
    return '';
}

export const lockedUntil = (record, now) => (ms(record?.lockedUntil) > now ? ms(record.lockedUntil) : null);

/* Los intentos después de un PIN equivocado. */
export function afterWrongPin(record, now) {
    const tries = (record?.tries || 0) + 1;
    return tries >= MAX_PIN_TRIES ? { tries: 0, lockedUntil: now + PIN_LOCK_MS, left: 0 } : { tries, lockedUntil: null, left: MAX_PIN_TRIES - tries };
}

/* ---------- turnos ---------- */

/* El día del local de un momento: hasta las 5 AM sigue siendo el anterior. */
export const shopDay = (at) => todayIn(new Date(ms(at) - DAY_START_MS));

/* Un turno abierto de otro día: se olvidó marcar la salida. */
export const isIncomplete = (shift, now) => shift.outAt == null && shopDay(shift.inAt) !== shopDay(now);

/*
 * Qué es esta pasada del equipo, según sus turnos:
 *   { type: 'in' } | { type: 'out', shift } | { type: 'repeat', last: 'in'|'out' }
 * Un turno olvidado de otro día no se cierra con la entrada de hoy.
 */
export function nextStaffMove(shifts, now) {
    const lastAt = (s) => Math.max(ms(s.inAt), ms(s.outAt) || 0);
    const latest = [...shifts].sort((a, b) => lastAt(b) - lastAt(a))[0];
    if (latest && Math.abs(now - lastAt(latest)) < REPEAT_MS) return { type: 'repeat', last: latest.outAt == null ? 'in' : 'out' };
    const open = shifts.filter((s) => s.outAt == null && !isIncomplete(s, now) && ms(s.inAt) <= now).sort((a, b) => ms(b.inAt) - ms(a.inAt))[0];
    return open ? { type: 'out', shift: open } : { type: 'in' };
}

/* Entrada y salida escritas a mano: '' si están bien. */
export function shiftProblem({ inAt, outAt, now, others = [] }) {
    if (!Number.isFinite(inAt)) return 'Falta la hora de entrada.';
    if (inAt > now || (outAt ?? 0) > now) return 'La hora no puede ser en el futuro.';
    if (outAt != null && !(outAt > inAt)) return 'La salida tiene que ser después de la entrada.';
    if (outAt != null && outAt - inAt > 24 * 60 * 60 * 1000) return 'Un turno no puede durar más de 24 horas.';
    const end = outAt ?? now;
    // Uno olvidado no tiene final: solo choca con su propia entrada.
    const clash = others.some((s) => ms(s.inAt) < end && (ms(s.outAt) ?? (isIncomplete(s, now) ? ms(s.inAt) + 1 : now)) > inAt);
    return clash ? 'Se cruza con otro turno de esa persona.' : '';
}

/* ---------- clientes ---------- */

export const isSameVisit = (visits, now) => visits.some((v) => Math.abs(now - ms(v.at)) < SAME_VISIT_MS);

export function minutesNow(now) {
    const [h, m] = new Date(now).toLocaleTimeString('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' }).split(':').map(Number);
    return h * 60 + m;
}

const startOf = (r) => {
    const [h, m] = String(r.time || '').split(':').map(Number);
    return Number.isFinite(h) ? h * 60 + (m || 0) : null;
};

/* La próxima reserva de hoy del cliente (o la que está corriendo): { reservation, startsIn } o null. */
export function bookingToday(reservations, uid, now) {
    const today = todayIn(new Date(now));
    const minutes = minutesNow(now);
    const next = reservations
        .filter((r) => r.uid === uid && r.date === today && ['approved', 'pending'].includes(r.status) && r.noShow !== true && startOf(r) !== null)
        .filter((r) => startOf(r) + (Number(r.duration) || 1) * 60 > minutes)
        .sort((a, b) => startOf(a) - startOf(b))[0];
    return next ? { reservation: next, startsIn: startOf(next) - minutes } : null;
}

export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';
export const initials = (name) => String(name || '').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase();

/* "faltan 1 h 5 min". */
export function waitLabel(minutes) {
    if (minutes <= 0) return 'ya empezó';
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `en ${[h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ')}`;
}

/* ---------- panel ---------- */

export const ALERTS = {
    pinLocked: '5 PIN equivocados: bloqueado 5 minutos',
    offlinePin: 'PIN equivocado sin internet: no se registró',
    offlineRejected: 'Una pasada sin internet no se pudo registrar',
    blockedCard: 'Usaron una tarjeta bloqueada',
    unknownCard: 'Pasaron una tarjeta sin dueño'
};

export const SOURCES = { card: 'TARJETA', offline: 'SIN INTERNET', manual: 'A MANO' };

/* Entradas, salidas y visitas en una sola lista, lo último primero. */
export function timeline(shifts, visits, { text = '' } = {}) {
    const needle = text.trim().toLowerCase();
    return [
        ...shifts.flatMap((s) => [
            { type: 'in', at: ms(s.inAt), source: s.inSource, name: s.name, shiftId: s.id, corrections: s.corrections },
            ...(s.outAt == null ? [] : [{ type: 'out', at: ms(s.outAt), source: s.outSource, name: s.name, shiftId: s.id, corrections: s.corrections }])
        ]),
        ...visits.map((v) => ({ type: 'visit', at: ms(v.at), source: v.source, name: v.name, by: v.byEmail, note: v.note }))
    ]
        .filter((x) => !needle || String(x.name).toLowerCase().includes(needle))
        .sort((a, b) => b.at - a.at);
}

/* "2026-12-28T14:05" escrito en el panel, en hora de Honduras (UTC-6, sin horario de verano). */
export const fromLocalInput = (value) => (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value || '') ? Date.parse(`${value.slice(0, 16)}:00-06:00`) : NaN);
export const toLocalInput = (at) => new Date(ms(at) - 6 * 60 * 60 * 1000).toISOString().slice(0, 16);
