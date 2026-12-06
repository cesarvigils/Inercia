import test from "node:test";
import assert from "node:assert/strict";
import { currentLabel, replyMessage, requestBlocker, requestTypeLabel, requestedLabel, sortRequests } from "../js/change-request-logic.js";

const reschedule = {
    type: "reschedule",
    reservationCode: "IN-1",
    requested: { date: "2026-12-12", time: "17:00" },
    current: { date: "2026-12-10", time: "14:00", duration: 2 },
    customer: { name: "Ana López" }
};
const cancel = { type: "cancel", reservationCode: "IN-2", requested: null, customer: { name: "Luis" } };

test("labels", () => {
    assert.equal(requestTypeLabel(reschedule), "CAMBIAR FECHA / HORA");
    assert.equal(requestTypeLabel(cancel), "CANCELAR");
    assert.equal(requestedLabel(reschedule), "12/12/2026 · 5:00 p. m.");
    assert.equal(requestedLabel(cancel), "Cancelar la reserva");
    assert.equal(currentLabel(reschedule), "10/12/2026 · 2:00 p. m. · 2 H");
    assert.equal(currentLabel(reschedule, { date: "2026-12-11", time: "12:00", duration: 1 }), "11/12/2026 · 12:00 p. m. · 1 H");
});

test("requestBlocker: only live, upcoming reservations can be approved", () => {
    assert.equal(requestBlocker(reschedule, null, "2026-12-06"), "La reserva ya no existe.");
    assert.equal(requestBlocker(reschedule, { status: "cancelled", date: "2026-12-10" }, "2026-12-06"), "La reserva ya no está activa.");
    assert.equal(requestBlocker(reschedule, { status: "approved", date: "2026-12-01" }, "2026-12-06"), "La fecha de la reserva ya pasó.");
    assert.equal(requestBlocker(reschedule, { status: "pending", date: "2026-12-10" }, "2026-12-06"), null);
});

test("replyMessage", () => {
    assert.match(replyMessage(reschedule, "approved"), /^Hola Ana, cambiamos tu reserva IN-1 a 12\/12\/2026/);
    assert.doesNotMatch(replyMessage(reschedule, "approved"), /\.\./, "no double period after p. m.");
    assert.equal(replyMessage(cancel, "approved"), "Hola Luis, cancelamos tu reserva IN-2 como pediste.");
    assert.match(replyMessage(cancel, "rejected", "Ya está pagada."), /no la pudimos aprobar\. Ya está pagada\./);
});

test("sortRequests: oldest first", () => {
    const list = sortRequests([{ id: "b", createdAt: "2026-12-05T10:00:00Z" }, { id: "a", createdAt: { toMillis: () => 1 } }]);
    assert.deepEqual(list.map((x) => x.id), ["a", "b"]);
});
