import assert from "node:assert/strict";
import test from "node:test";

import { bookingTimes, clock, finishedSessions, isRunning, liveSessions, minutesOf, rigMinutes, sameRigTypes, sessionOf, sessionOnRig, spanLabel, timeOf, timeToday } from "../js/use-logic.js";
import { endSession, moveSession, startSession } from "../js/use-writes.js";
import { takenRigIds } from "../js/reservation-logic.js";
import { createManualReservation, saveReservationEdit } from "../js/reservation-writes.js";
import { createFakeFirestore } from "./helpers/fake-firestore.mjs";

const NOW = new Date("2026-12-26T22:43:00Z"); // 4:43 PM en Honduras
const user = { uid: "u1", email: "e@x.test" };
const rig = (id, type = "standard") => ({ id, name: id, type });
const start = (deps, extra = {}) => startSession(deps, { rigs: [rig("s1")], startedAt: NOW, minutes: 60, customerName: "Ana", user, ...extra });

test("reloj y duraciones", () => {
    assert.equal(clock(65_000), "1:05");
    assert.equal(clock(3_725_000), "1:02:05");
    assert.equal(clock(-5), "0:00");
    assert.equal(spanLabel(80), "1 h 20 min");
    assert.equal(spanLabel(120), "2 h");
    assert.equal(spanLabel(0), "0 min");
});

test("hora escrita: de hoy, nunca del futuro, y anoche pasada la medianoche", () => {
    assert.equal(timeToday("16:10", NOW).toISOString(), "2026-12-26T22:10:00.000Z");
    assert.equal(timeToday("17:00", NOW), null);
    assert.equal(timeToday("", NOW), null);
    assert.equal(timeToday("23:50", new Date("2026-12-27T06:10:00Z")).toISOString(), "2026-12-27T05:50:00.000Z");
    assert.equal(timeOf(NOW), "16:43");
});

test("la reserva de quien llega sin reserva cae en media hora exacta", () => {
    assert.deepEqual(bookingTimes("16:43"), ["16:30", "17:00"]);
    assert.deepEqual(bookingTimes("16:50"), ["17:00"]);
    assert.deepEqual(bookingTimes("16:00"), ["16:00"]);
    assert.deepEqual(bookingTimes("23:55"), ["23:30"]);
});

test("el tiempo sigue a la reserva si le suman horas", () => {
    assert.equal(minutesOf({ minutes: 60 }, { duration: 2 }), 120);
    assert.equal(minutesOf({ minutes: 60 }, null), 60);
});

test("tipos de simulador al vincular", () => {
    assert.equal(sameRigTypes([rig("a")], [rig("b", "STANDARD")]), true);
    assert.equal(sameRigTypes([rig("a")], [rig("b", "premium")]), false);
    assert.equal(sameRigTypes([rig("a")], [rig("a"), rig("b")]), false);
});

test("uso del día: sin borrados, con el contador abierto", () => {
    const at = (iso) => ({ toDate: () => new Date(iso) });
    const list = [
        { id: "1", date: "2026-12-26", rigs: [rig("s1")], startedAt: at("2026-12-26T20:00:00Z"), endedAt: at("2026-12-26T21:10:00Z"), reservationId: "r1" },
        { id: "2", date: "2026-12-26", rigs: [rig("s1"), rig("s2")], startedAt: at("2026-12-26T22:33:00Z"), endedAt: null, reservationId: "r2" },
        { id: "3", date: "2026-12-26", rigs: [rig("s2")], startedAt: at("2026-12-26T20:00:00Z"), endedAt: at("2026-12-26T21:00:00Z"), voided: true, reservationId: "r3" }
    ];
    assert.equal(rigMinutes(list, "s1", "2026-12-26", NOW.getTime()), 80);
    assert.equal(rigMinutes(list, "s2", "2026-12-26", NOW.getTime()), 10);
    assert.deepEqual(finishedSessions(list, "2026-12-26").map((s) => s.id), ["1"]);
    assert.equal(sessionOnRig(list, "s2").id, "2");
    assert.equal(sessionOf(list, "r3"), null);
});

test("dos personas no pueden empezar el mismo simulador", async () => {
    const { deps, get: read } = createFakeFirestore();
    const id = await start(deps);
    await assert.rejects(start(deps, { rigs: [rig("s2"), rig("s1")] }), { code: "rig-busy" });
    assert.equal(read("rigUse", "s2"), undefined);
    const session = { id, ...read("sessions", id) };
    assert.equal(session.date, "2026-12-26");
    assert.equal(await endSession(deps, { session, endedAt: NOW, user }), true);
    assert.equal(read("rigUse", "s1"), undefined);
    assert.equal(isRunning(read("sessions", id)), false);
    // Terminar otra vez no cambia nada; y el simulador ya se puede usar.
    assert.equal(await endSession(deps, { session, endedAt: new Date(), user }), false);
    await start(deps);
});

test("cambiar de simulador suelta el anterior y respeta al que está en el nuevo", async () => {
    const { deps, get: read } = createFakeFirestore();
    const id = await start(deps);
    await start(deps, { rigs: [rig("s3")] });
    const session = { id, ...read("sessions", id) };
    await assert.rejects(moveSession(deps, { session, rigs: [rig("s3")] }), { code: "rig-busy" });
    await moveSession(deps, { session, rigs: [rig("s2")] });
    assert.equal(read("rigUse", "s1"), undefined);
    assert.equal(read("rigUse", "s2").sessionId, id);
});

test("terminar antes libera lo que sobra de la reserva, y editarla después no pisa al que entró", async () => {
    const rigs = [{ id: "s1", number: 1, name: "Simulador 1", type: "standard" }];
    const booked = { date: "2026-12-26", duration: 2, selectedRigs: rigs, customer: { name: "A" }, paymentMethod: "efectivo", status: "approved", code: "A", uid: "u", pricing: { total: 400 } };
    const { deps, get } = createFakeFirestore();
    const hasRig = (r, x) => r.rigs.some((y) => y.id === x.id);
    const { id } = await createManualReservation(deps, { ...booked, time: "16:00" });
    const at = (iso) => new Date(iso);
    const sid = await start(deps, { startedAt: at("2026-12-26T22:00:00Z"), minutes: 120, reservation: { id, code: "A" } });
    await assert.rejects(createManualReservation(deps, { ...booked, time: "17:00" }), { code: "slot-taken" });
    await endSession(deps, { session: { id: sid, ...get("sessions", sid) }, endedAt: at("2026-12-26T22:43:00Z"), user });
    assert.equal(get("reservations", id).freedFrom, "17:00");
    assert.ok(get("reservationLocks", "2026-12-26_1630_s1"));
    assert.equal(get("reservationLocks", "2026-12-26_1700_s1"), undefined);
    const first = () => ({ id, ...get("reservations", id) });
    const taken = (time) => takenRigIds({ reservations: [first()], date: "2026-12-26", time, duration: 1, rigs, hasRig }).has("s1");
    assert.deepEqual([taken("16:30"), taken("17:00")], [true, false]);

    const second = await createManualReservation(deps, { ...booked, duration: 1, time: "17:00" });
    const edit = (extra) => saveReservationEdit(deps, { reservation: first(), currentRigIds: ["s1"], date: "2026-12-26", time: "16:00", duration: 2, selectedRigs: rigs, paymentMethod: "tarjeta", pricing: {}, uid: "u", ...extra });
    await edit();
    await edit({ duration: 1 });
    assert.equal(get("reservationLocks", "2026-12-26_1700_s1").reservationId, second.id);
    assert.equal(get("reservations", id).freedFrom, "17:00");
    await assert.rejects(edit({ duration: 3 }), { code: "slot-taken" });
    await edit({ time: "13:00", duration: 1 });
    assert.deepEqual(get("reservations", id).freedFrom, deps.deleteField());
    assert.ok(get("reservationLocks", "2026-12-26_1330_s1"));
    assert.equal(get("reservationLocks", "2026-12-26_1700_s1").reservationId, second.id);
});

test("borrar o cancelar la reserva saca su contador", () => {
    const s = (id, reservationId, date = "2026-12-26") => ({ id, reservationId, date });
    const list = [s("viva", "r1"), s("borrada", "r2"), s("cancelada", "r3"), s("vieja", "r4", "2026-11-30"), s("suelta", null)];
    const reservations = [{ id: "r1", status: "approved" }, { id: "r3", status: "cancelled" }];
    assert.deepEqual(liveSessions(list, reservations, "2026-12-01").map((x) => x.id), ["viva", "vieja", "suelta"]);
});

test("un contador colgado de una reserva borrada no impide empezar otro", async () => {
    for (const reservations of [{}, { r1: { status: "cancelled" } }]) {
        const { deps, get: read } = createFakeFirestore({ reservations });
        const old = await start(deps, { reservation: { id: "r1", code: "A" } });
        const id = await start(deps);
        assert.equal(read("rigUse", "s1").sessionId, id);
        assert.equal(isRunning(read("sessions", old)), false);
        assert.equal(read("sessions", old).voided, true);
    }
    const { deps } = createFakeFirestore({ reservations: { r1: { status: "approved" } } });
    await start(deps, { reservation: { id: "r1", code: "A" } });
    await assert.rejects(start(deps), { code: "rig-busy" });
});

test("aviso a los 10 minutos: una vez, y otra al terminarse", async () => {
    const { shouldAlert, stageOf } = await import("../js/use-logic.js");
    assert.deepEqual([601_000, 600_000, 1, 0, -5].map(stageOf), ["", "soon", "soon", "over", "over"]);
    assert.equal(shouldAlert("", "soon"), true);
    assert.equal(shouldAlert("soon", "soon"), false);
    assert.equal(shouldAlert("soon", "over"), true);
    assert.equal(shouldAlert(undefined, "soon"), true, "se abrió el panel con 6 minutos");
    assert.equal(shouldAlert(undefined, "over"), false, "ya venía pasado");
    assert.equal(shouldAlert("soon", ""), false, "le sumaron tiempo");
});
