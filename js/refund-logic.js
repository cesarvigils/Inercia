/*
 * Lógica pura de REEMBOLSOS: qué reservas pagadas se pueden reembolsar,
 * cuánto queda por devolver, y las dos formas de hacerlo.
 *
 * Por PAYPAL: lo hace api/paypal/refund.js del sitio principal (rama main),
 * donde están las credenciales. Verifica el token de Firebase contra
 * adminUsers/{uid}, reembolsa el capture y guarda payment.refundedHNL y
 * payment.refunds[]. vercel.json reescribe /api/paypal/refund hacia el
 * sitio, así que desde el navegador es una llamada al mismo origen.
 *
 * En EFECTIVO o por TRANSFERENCIA: la plata se devuelve por fuera y acá
 * solo se registra (saveManualRefund), en los mismos campos. Lo que se
 * devolvió en efectivo sale del CIERRE DE CAJA de ese día.
 *
 * Tests: tests/refund-logic.test.mjs.
 */

import { fdate, paymentMethodOf, reservationTotal, toDate, todayIn } from "./format.js";

export const REFUND_ENDPOINT = "/api/paypal/refund";

// Estados de payment con los que api/paypal/refund.js deja reembolsar.
// "refunded" se incluye para que el historial siga visible; su saldo es 0.
export const PAID_PAYMENT_STATUSES = ["paid", "partially_refunded", "refunded"];

const problem = (message) => Object.assign(new Error(message), { userFacing: true });
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

export const MANUAL_REFUND_METHODS = ["efectivo", "transferencia"];

const refundsOf = (r) => (Array.isArray(r?.payment?.refunds) ? r.payment.refunds : []);

/*
 * Lo que de verdad pagó, o null si no consta que haya pagado:
 *   PayPal         el capture
 *   en el local    solo si está marcada PAGADA
 *   transferencia  aprobada alguna vez (se revisó el comprobante), o con
 *                  comprobante aunque después se haya rechazado
 */
function receivedHNL(r) {
    const payment = r?.payment;
    if (payment?.method === "paypal") {
        if (!payment.paypalCaptureId || !PAID_PAYMENT_STATUSES.includes(payment.status)) return null;
        return round2(payment.totalHNL ?? r.pricing?.total ?? 0);
    }
    if (r?.paid?.at) return round2(r.paid.amount);
    if (paymentMethodOf(r) !== "transferencia") return null;
    const sent = r.status === "approved" || r.confirmation?.approvedAt || (["rejected", "cancelled"].includes(r.status) && r.paymentProof);
    return sent ? round2(reservationTotal(r)) : null;
}

/* Resumen de pago y reembolsos de una reserva, o null si no hay nada que devolver. */
export function refundInfo(reservation) {
    const totalHNL = receivedHNL(reservation);
    if (!totalHNL) return null;
    const payment = typeof reservation.payment === "object" ? reservation.payment : {};
    const method = String(reservation.paid?.method || paymentMethodOf(reservation)).toLowerCase();
    const refundedHNL = round2(payment.refundedHNL);
    const remainingHNL = Math.max(0, round2(totalHNL - refundedHNL));
    const refunds = refundsOf(reservation);
    // Con el saldo entero PayPal devuelve todo lo que queda del cobro, sin
    // saber lo que ya se dio por fuera: después de uno manual, va manual.
    const manual = refunds.some((x) => isManualRefund(x) && !x.voided);
    return {
        method,
        totalHNL,
        refundedHNL,
        remainingHNL,
        amountUSD: payment.amountUSD ?? null,
        refundedUSD: payment.refundedUSD ?? "0.00",
        paymentStatus: refundedHNL <= 0 ? payment.status && method === "paypal" ? payment.status : "paid" : remainingHNL > 0 ? "partially_refunded" : "refunded",
        lastRefundStatus: payment.lastRefundStatus || null,
        refunds,
        refundable: remainingHNL > 0,
        methods: [...(method === "paypal" && !manual ? ["paypal"] : []), ...(method === "transferencia" ? [...MANUAL_REFUND_METHODS].reverse() : MANUAL_REFUND_METHODS)]
    };
}

export const isManualRefund = (refund) => MANUAL_REFUND_METHODS.includes(refund?.method);

/* El día de un reembolso, en Honduras. */
export function refundDay(refund) {
    if (refund.date) return refund.date;
    const at = toDate(refund.createdAt || refund.at);
    return at && Number.isFinite(at.getTime()) ? todayIn(at) : "";
}

/* Lo devuelto en efectivo ese día, para el cierre de caja. */
export const cashRefunds = (reservations, date) =>
    reservations.flatMap((r) =>
        refundsOf(r)
            .filter((x) => x.method === "efectivo" && !x.voided && refundDay(x) === date)
            .map((x) => ({ id: r.id, label: `${r.code || r.id} · ${r.customer?.name || "Cliente"}`, amount: round2(x.amountHNL) }))
    );

/* Total devuelto por método: { paypal, efectivo, transferencia }. */
export function refundTotals(reservations) {
    const totals = { paypal: 0, efectivo: 0, transferencia: 0 };
    for (const x of reservations.flatMap(refundsOf)) {
        if (!x.voided) totals[isManualRefund(x) ? x.method : "paypal"] += Number(x.amountHNL) || 0;
    }
    return Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, round2(value)]));
}

/* Los campos de payment que cambian al agregar o quitar un reembolso manual. */
function refundFields(reservation, refunds, refundedHNL) {
    const total = receivedHNL(reservation) || 0;
    return {
        refunds,
        refundedHNL: Math.max(0, round2(refundedHNL)),
        // Para encontrarlos en el cierre de un día sin leer todas las reservas.
        cashRefundDays: [...new Set(refunds.filter((x) => x.method === "efectivo" && !x.voided).map(refundDay))],
        ...(paymentMethodOf(reservation) === "paypal" && {
            status: refundedHNL <= 0 ? "paid" : refundedHNL >= total - 0.01 ? "refunded" : "partially_refunded"
        })
    };
}

async function changeRefunds(deps, id, change) {
    const { db, doc, runTransaction, serverTimestamp } = deps;
    let next = null;
    await runTransaction(db, async (tx) => {
        const ref = doc(db, "reservations", id);
        const snapshot = await tx.get(ref);
        if (!snapshot.exists()) throw problem("La reserva ya no existe.");
        const current = { id, ...snapshot.data() };
        const fields = change(current);
        // En reservas viejas `payment` es un texto.
        const payment = typeof current.payment === "object" ? current.payment : { method: paymentMethodOf(current) };
        next = { ...payment, ...fields };
        tx.update(ref, { payment: next, updatedAt: serverTimestamp() });
    });
    return next;
}

/* Registra plata que ya se devolvió en efectivo o por transferencia. */
export function saveManualRefund(deps, { reservationId, amountHNL, method, date, note = "", user, refundId, now = new Date() }) {
    if (!MANUAL_REFUND_METHODS.includes(method)) throw problem("Elegí cómo se devolvió.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) || date > todayIn(now)) throw problem("Revisá la fecha.");
    return changeRefunds(deps, reservationId, (r) => {
        const info = refundInfo(r);
        const amount = round2(amountHNL);
        // Se revisa con lo guardado: otra persona pudo reembolsar recién.
        if (!info || !(amount > 0) || amount > info.remainingHNL) {
            throw problem(info ? `El saldo ahora es L ${info.remainingHNL}.` : "Esta reserva no tiene un pago registrado.");
        }
        const refund = {
            id: refundId, method, date, status: "COMPLETED", amountHNL: amount, note: String(note).trim().slice(0, 120),
            createdBy: user.uid, byEmail: user.email || null, createdAt: now.toISOString()
        };
        return refundFields(r, [...info.refunds, refund], info.refundedHNL + amount);
    });
}

/* Uno registrado por error: queda en la lista, tachado, y no cuenta. */
export function voidManualRefund(deps, { reservationId, refundId, user }) {
    return changeRefunds(deps, reservationId, (r) => {
        const target = refundsOf(r).find((x) => x.id === refundId && isManualRefund(x) && !x.voided);
        if (!target) throw problem("Ese reembolso ya no está.");
        const refunds = refundsOf(r).map((x) => (x === target ? { ...x, voided: true, voidedByEmail: user.email || null } : x));
        return refundFields(r, refunds, Number(r.payment.refundedHNL || 0) - target.amountHNL);
    });
}

/* "26/12/2026 · efectivo" para el historial. */
export const refundLabel = (x) => `${fdate(refundDay(x))} · ${isManualRefund(x) ? x.method.toUpperCase() : "PAYPAL"}`;

export function refundStatusLabel(info) {
    if (!info) return "";
    const base = {
        paid: "PAGADO",
        partially_refunded: "REEMBOLSO PARCIAL",
        refunded: "REEMBOLSADO"
    }[info.paymentStatus] || String(info.paymentStatus || "").toUpperCase();
    return info.lastRefundStatus === "PENDING" ? `${base} (PENDIENTE EN PAYPAL)` : base;
}

/* Se rechazó o canceló y todavía tiene plata del cliente. */
export const owesRefund = ({ reservation, info }) => info.refundable && ["rejected", "cancelled"].includes(reservation.status);

/*
 * Filas para la tabla de REEMBOLSOS, más reciente primero.
 *   filter "due"      -> rechazadas o canceladas con plata sin devolver
 *   filter "pending"  -> con saldo que se puede devolver
 *   filter "refunded" -> con al menos un reembolso hecho
 *   filter "all"      -> todas las pagadas
 */
export function refundRows(reservations, filter = "pending") {
    return (reservations || [])
        .map((reservation) => ({ reservation, info: refundInfo(reservation) }))
        .filter(({ reservation, info }) => {
            if (!info) return false;
            if (filter === "due") return owesRefund({ reservation, info });
            if (filter === "pending") return info.refundable;
            if (filter === "refunded") return info.refundedHNL > 0;
            return true;
        })
        .sort((a, b) =>
            `${b.reservation.date || ""} ${b.reservation.time || ""}`.localeCompare(
                `${a.reservation.date || ""} ${a.reservation.time || ""}`
            )
        );
}

/*
 * Valida el monto que escribió el admin. Vacío = reembolso total del
 * saldo. Devuelve { amountHNL } (null = total) o { error }.
 */
export function parseRefundAmount(input, remainingHNL) {
    const raw = String(input ?? "").trim().replace(",", ".");
    if (!raw) return { amountHNL: null };

    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount <= 0) {
        return { error: "Ingresá un monto mayor a 0." };
    }
    const rounded = round2(amount);
    if (rounded > round2(remainingHNL)) {
        return { error: `El monto no puede ser mayor al saldo (L ${round2(remainingHNL)}).` };
    }
    // El saldo exacto es un reembolso total; el servidor lo trata igual.
    return { amountHNL: rounded === round2(remainingHNL) ? null : rounded };
}

/*
 * POST al endpoint de reembolso con el ID token del admin. fetchImpl se
 * pasa por parámetro para que los tests no hagan red.
 */
export async function requestRefund({ user, reservationId, amountHNL = null, fetchImpl = fetch }) {
    if (!user) throw new Error("Tenés que iniciar sesión.");
    const token = await user.getIdToken();

    const response = await fetchImpl(REFUND_ENDPOINT, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(
            amountHNL == null ? { reservationId } : { reservationId, amountHNL }
        )
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) {
        throw new Error(data.error || `No se pudo hacer el reembolso (HTTP ${response.status}).`);
    }
    return data;
}

/*
 * Lo que quedó de una reserva después de sus reembolsos (VENTAS, clientes,
 * promos). Si le bajaron el total y se le devolvió la diferencia, se resta
 * de lo que pagó, no del total ya bajado.
 */
export function netTotal(reservation) {
    const total = round2(reservation?.pricing?.total);
    const refunded = round2(reservation?.payment?.refundedHNL);
    if (!refunded) return total;
    return Math.max(0, round2(Math.max(total, receivedHNL(reservation) || 0) - refunded));
}
