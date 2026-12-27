/*
 * UTILIZACIÓN DE RIGS, sin DOM ni Firebase (tests/use-logic.test.mjs).
 *
 *   sessions/{id}  { rigs: [{ id, name, type }], date, startedAt, endedAt,
 *                    minutes, customerName, reservationId, reservationCode,
 *                    walkIn, voided, startedBy… }
 *   rigUse/{rigId} { sessionId }  quién tiene el simulador ahora, para que
 *                                 dos personas no lo empiecen a la vez.
 *
 * Un contador siempre va con una reserva. Si el cliente llegó sin reserva se
 * le crea una en el momento: así el sitio no vende ese horario y el cobro
 * entra en VENTAS y en el CIERRE DE CAJA como cualquier otro.
 */

import { minutesToTime, toDate, todayIn } from "./format.js";
import { LOCK_SLOT_MINUTES, hm, normalizeRigType } from "./reservation-logic.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const isRunning = (session) => Boolean(session) && !session.endedAt && session.voided !== true;
export const startMs = (session) => toDate(session.startedAt)?.getTime() || 0;
export const endMs = (session) => toDate(session.endedAt)?.getTime() || 0;

const CLOSED = ["cancelled", "rejected"];

/* La reserva ya no va: la borraron, la cancelaron o la rechazaron. */
export const reservationGone = (reservation) => !reservation || CLOSED.includes(reservation.status);

/*
 * Los contadores que cuentan: sin los de reservas borradas o canceladas. Una
 * reserva anterior a `from` no está cargada, así que de esas no se sabe.
 */
export function liveSessions(sessions, reservations, from) {
    const byId = new Map(reservations.map((r) => [r.id, r]));
    return sessions.filter((s) => !s.reservationId || !(s.date > from) || !reservationGone(byId.get(s.reservationId)));
}

/* El contador de una reserva (los borrados no cuentan). */
export const sessionOf = (sessions, reservationId) =>
    sessions.find((s) => s.reservationId === reservationId && isRunning(s)) ||
    sessions.find((s) => s.reservationId === reservationId && s.voided !== true) ||
    null;

export const sessionOnRig = (sessions, rigId) => sessions.find((s) => isRunning(s) && s.rigs.some((rig) => rig.id === rigId)) || null;

/* El tiempo pagado: el de la reserva como esté ahora (si le sumaron horas, cuenta). */
export const minutesOf = (session, reservation) => (Number(reservation?.duration) || 0) * 60 || Number(session.minutes) || 60;

/* Con cuánto tiempo se avisa que un contador está por terminar. */
export const SOON_MINUTES = 10;

/* "" (le falta), "soon" (10 minutos o menos) u "over" (se le terminó). */
export const stageOf = (left) => (left <= 0 ? "over" : left <= SOON_MINUTES * MINUTE ? "soon" : "");

/*
 * ¿Hay que avisar? Una vez al entrar en cada etapa. Al abrir el panel sí se
 * avisa de uno al que le quedan minutos, pero no de los que ya venían pasados
 * (`before` es undefined la primera vez que se ve).
 */
export const shouldAlert = (before, stage) => Boolean(stage) && stage !== before && !(before === undefined && stage === "over");

/* 3725000 -> "1:02:05", 65000 -> "1:05". */
export function clock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const [h, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
    return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s).padStart(2, "0")}`;
}

/* 80 -> "1 h 20 min". */
export function spanLabel(minutes) {
    const total = Math.max(0, Math.round(minutes));
    const [h, m] = [Math.floor(total / 60), total % 60];
    return [h && `${h} h`, (m || !h) && `${m} min`].filter(Boolean).join(" ");
}

export const usedMinutes = (session, now = Date.now()) => Math.max(0, ((endMs(session) || now) - startMs(session)) / MINUTE);

/*
 * "16:43" de hoy en Honduras (UTC-6, sin horario de verano) -> Date. Si esa
 * hora todavía no llega, es un error; salvo pasada la medianoche, que "23:50"
 * es de anoche.
 */
export function timeToday(time, now = new Date()) {
    if (!/^\d{1,2}:\d{2}$/.test(String(time || ""))) return null;
    const [y, m, d] = todayIn(now).split("-").map(Number);
    const at = Date.UTC(y, m - 1, d, 6) + hm(time) * MINUTE;
    if (at <= now.getTime()) return new Date(at);
    return at - now.getTime() > DAY / 2 ? new Date(at - DAY) : null;
}

export const timeOf = (date) =>
    new Intl.DateTimeFormat("en-GB", { timeZone: "America/Tegucigalpa", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);

/*
 * A qué hora queda anotada la reserva de alguien que llegó sin reserva. Los
 * horarios se bloquean de media en media hora, igual que en el sitio: va la
 * media hora más cercana y, si esa está tomada, la que sigue.
 */
export function bookingTimes(time) {
    const minutes = hm(time);
    const last = 24 * 60 - LOCK_SLOT_MINUTES;
    const near = Math.round(minutes / LOCK_SLOT_MINUTES) * LOCK_SLOT_MINUTES;
    const next = Math.ceil(minutes / LOCK_SLOT_MINUTES) * LOCK_SLOT_MINUTES;
    return [...new Set([near, next].map((x) => Math.min(x, last)))].map(minutesToTime);
}

/* ¿Los simuladores en uso son del mismo tipo que los de la reserva? */
export function sameRigTypes(a, b) {
    const types = (rigs) => rigs.map((rig) => normalizeRigType(rig.type)).sort().join();
    return a.length === b.length && types(a) === types(b);
}

export const sessionRigs = (rigs) => rigs.map((rig) => ({ id: rig.id || rig.rigId, name: rig.name, type: normalizeRigType(rig.type) }));

/* Lo que se usó hoy, lo último primero. */
export const finishedSessions = (sessions, date) =>
    sessions.filter((s) => s.voided !== true && s.endedAt && s.date === date).sort((a, b) => endMs(b) - endMs(a));

/* Minutos de uso de un simulador en el día, con lo que lleva el contador abierto. */
export const rigMinutes = (sessions, rigId, date, now = Date.now()) =>
    sessions
        .filter((s) => s.voided !== true && s.date === date && s.rigs.some((rig) => rig.id === rigId))
        .reduce((sum, s) => sum + usedMinutes(s, now), 0);
