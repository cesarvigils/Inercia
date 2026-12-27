/*
 * Pagos en el local, sin DOM ni Firebase (tests/cash-logic.test.mjs):
 *   - la marca PAGADA de una reserva (`paid`, un campo aparte de `payment`
 *     porque en reservas viejas `payment` es un texto);
 *   - el CIERRE DE CAJA del día.
 *
 *   paid: { at, by, byEmail, amount, method }
 */

import { paidFromCash } from "./expense-logic.js";
import { TIME_ZONE, paymentMethodOf, reservationTotal, toDate, todayIn } from "./format.js";
import { cashRefunds, netTotal } from "./refund-logic.js";
import { countsAsSale, isLocalPayment } from "./sales-logic.js";

export const isMarkedPaid = (r) => Boolean(r?.paid && r.paid.at);

/* Aprobada, se paga en el local, tiene total, y nadie la marcó PAGADA. */
export const owesPayment = (r) =>
    r?.status === "approved" && r.noShow !== true && isLocalPayment(r) && netTotal(r) > 0 && !isMarkedPaid(r);

/*
 * El badge PAGADA / POR COBRAR (o null). Las reservas de antes de hoy sin
 * marca no dicen POR COBRAR: son de cuando la marca no existía.
 */
export function paidBadge(r, todayStr) {
    if (isMarkedPaid(r)) return "PAGADA";
    return owesPayment(r) && String(r.date || "") >= todayStr ? "POR COBRAR" : null;
}

/* Si EDITAR subió el total después de cobrar: lo que falta (0 si nada). */
export const stillOwed = (r) =>
    isMarkedPaid(r) ? Math.max(0, Math.round((reservationTotal(r) - Number(r.paid.amount || 0)) * 100) / 100) : 0;

const dayOf = (value) => {
    const date = toDate(value);
    return date && Number.isFinite(date.getTime()) ? todayIn(date, TIME_ZONE) : null;
};
const add = (list, key) => Math.round(list.reduce((sum, x) => sum + (Number(x[key]) || 0), 0) * 100) / 100;

/*
 * Lo que tendría que haber en la caja: reservas cobradas ESE DÍA en efectivo
 * (por la fecha en que se marcaron, no la de la reserva) + ventas manuales
 * en efectivo - gastos pagados con plata de la caja - reembolsos dados en
 * efectivo. Una cancelada que ya pagó cuenta: esa plata está en la caja hasta
 * que se registre su reembolso. `unpaid`: reservas de ese día sin marcar.
 */
export function cashClosing({ reservations = [], sales = [], expenses = [], date }) {
    const collected = reservations
        .filter((r) => isMarkedPaid(r) && dayOf(r.paid.at) === date)
        .map((r) => ({
            id: r.id,
            label: `${r.code || r.id} · ${r.customer?.name || "Cliente"}`,
            method: String(r.paid.method || paymentMethodOf(r)).toLowerCase(),
            total: Number(r.paid.amount) || 0
        }));
    const sold = sales
        .filter((s) => countsAsSale(s) && dayOf(s.createdAt) === date)
        .map((s) => ({ id: s.id, method: String(s.paymentMethod || "").toLowerCase(), total: Number(s.total) || 0 }));

    const cashOf = (list) => list.filter((x) => x.method === "efectivo");
    const reservationsCash = add(cashOf(collected), "total");
    const salesCash = add(cashOf(sold), "total");
    const expensesCash = add(expenses.filter((x) => paidFromCash(x) && x.date === date), "amount");
    const refunds = cashRefunds(reservations, date);
    const refundsCash = add(refunds, "amount");
    const balance = Math.round((reservationsCash + salesCash - expensesCash - refundsCash) * 100) / 100;
    return {
        reservationsCash,
        salesCash,
        expensesCash,
        refundsCash,
        refunds,
        // Si se pagó más de lo que entró, la diferencia salió del fondo de caja.
        expected: Math.max(0, balance),
        fromFund: Math.max(0, -balance),
        collected,
        unpaid: reservations
            .filter((r) => r.date === date && owesPayment(r))
            .sort((a, b) => String(a.time).localeCompare(String(b.time)))
            .map((r) => ({ id: r.id, time: r.time, label: `${r.code || r.id} · ${r.customer?.name || "Cliente"}`, total: netTotal(r) }))
    };
}

/* Contado contra esperado. "" o texto -> null (todavía no contó). */
export function cashDifference(expected, counted) {
    const text = String(counted ?? "").trim();
    if (!text || !Number.isFinite(Number(text)) || Number(text) < 0) return null;
    return Math.round((Number(text) - expected) * 100) / 100;
}
