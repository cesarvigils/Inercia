import assert from "node:assert/strict";
import test from "node:test";

import { daySummary } from "../js/calendar-logic.js";
import { cashClosing, cashDifference, owesPayment, paidBadge, stillOwed } from "../js/cash-logic.js";
import { buildSalesRows } from "../js/sales-logic.js";

const DAY = "2026-12-26";
const at = (iso) => ({ toDate: () => new Date(iso) });
const booking = (extra = {}) => ({
    id: "r", code: "IN-1", status: "approved", date: DAY, time: "15:00", duration: 1,
    customer: { name: "Ana" }, payment: "efectivo", pricing: { total: 200 }, rigs: [{ id: "s1" }], ...extra
});
const paid = (extra = {}) => ({ at: at(`${DAY}T22:00:00Z`), amount: 200, method: "efectivo", ...extra });

test("no-show que iba a pagar en el local no es ingreso; pagado sí", () => {
    const list = [
        booking({ id: "vino" }),
        booking({ id: "falto", noShow: true }),
        booking({ id: "faltoTarjeta", noShow: true, payment: { method: "tarjeta" } }),
        booking({ id: "faltoPaypal", noShow: true, payment: { method: "paypal" } }),
        booking({ id: "faltoPagada", noShow: true, paid: paid() })
    ];
    assert.deepEqual(buildSalesRows({ reservations: list }).map((r) => r.id), ["vino", "faltoPaypal", "faltoPagada"]);
    assert.equal(daySummary(list, DAY, 8, 9).income, 600);
});

test("POR COBRAR: solo lo que se paga en el local, de hoy en adelante", () => {
    assert.equal(paidBadge(booking(), DAY), "POR COBRAR");
    assert.equal(paidBadge(booking({ date: "2026-12-01" }), DAY), null);
    assert.equal(paidBadge(booking({ paid: paid() }), DAY), "PAGADA");
    for (const extra of [{ payment: { method: "paypal" } }, { payment: { method: "transferencia" } }, { status: "pending" }, { noShow: true }, { pricing: { total: 0 } }]) {
        assert.equal(owesPayment(booking(extra)), false, JSON.stringify(extra));
    }
});

test("si suben el total después de cobrar, dice cuánto falta", () => {
    assert.equal(stillOwed(booking({ paid: paid(), pricing: { total: 350 } })), 150);
    assert.equal(stillOwed(booking({ paid: paid() })), 0);
});

test("cierre: cuenta el efectivo cobrado ese día (hora de Honduras)", () => {
    const result = cashClosing({
        date: DAY,
        reservations: [
            booking({ id: "a", paid: paid() }),
            booking({ id: "otroDia", date: "2026-12-25", paid: paid({ amount: 100 }) }),
            booking({ id: "noche", paid: paid({ amount: 50, at: at("2026-12-27T03:00:00Z") }) }),
            booking({ id: "ayer", paid: paid({ at: at("2026-12-26T03:00:00Z") }) }),
            booking({ id: "conTarjeta", paid: paid({ method: "tarjeta" }) }),
            booking({ id: "cancelada", status: "cancelled", paid: paid() }),
            booking({ id: "debe", code: "IN-9" })
        ],
        sales: [
            { id: "v1", total: 30, paymentMethod: "efectivo", createdAt: at(`${DAY}T20:00:00Z`) },
            { id: "v2", total: 99, paymentMethod: "efectivo", createdAt: at(`${DAY}T20:00:00Z`), voided: true },
            { id: "v3", total: 40, paymentMethod: "tarjeta", createdAt: at(`${DAY}T20:00:00Z`) }
        ]
    });
    // La cancelada pagó: su plata sigue en la caja hasta reembolsarla.
    assert.equal(result.reservationsCash, 550);
    assert.equal(result.salesCash, 30);
    assert.equal(result.expected, 580);
    assert.deepEqual(result.unpaid.map((r) => r.id), ["debe"]);
});

test("diferencia de caja", () => {
    assert.equal(cashDifference(380, "380"), 0);
    assert.equal(cashDifference(380, "360.5"), -19.5);
    assert.equal(cashDifference(0, "0"), 0);
    assert.equal(cashDifference(380, ""), null);
    assert.equal(cashDifference(380, "-5"), null);
});
