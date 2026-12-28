/*
 * Herramientas del panel sin DOM ni Firebase (ver
 * tests/admin-insights.test.mjs):
 *   - occupancyHeatmap()   ocupación promedio por día de la semana y hora;
 *   - reservationsCsv()    EXPORTAR RESERVAS;
 *   - bulkApprovable()     qué aprueba APROBAR PENDIENTES;
 *   - logEntry()/describeLog()  registro de actividad (adminLog).
 */

import { csvCell, paymentLabel } from "./sales-logic.js";
import { hm } from "./reservation-logic.js";
import { paymentMethodOf, weekdayOf } from "./format.js";

const rigCount = (reservation) => (reservation.rigs || reservation.simulators || []).length || 1;
const methodOf = paymentMethodOf;

const daysBetween = (from, to) => {
    const [ay, am, ad] = from.split("-").map(Number);
    const [by, bm, bd] = to.split("-").map(Number);
    return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
};

/*
 * Simuladores ocupados en promedio, por día de la semana (0 domingo) y hora
 * de inicio, entre `from` (incluido) y `to` (excluido). Cuentan las
 * aprobadas (y las pendientes con includePending). Una reserva que empieza
 * 15:30 ocupa las filas de las 15 y las 16, como en el calendario.
 *
 * Devuelve { cells: { [weekday]: { [hour]: promedio } }, max, hours[], weeks }.
 */
export function occupancyHeatmap(reservations, { from, to, includePending = false }) {
    const totals = {};
    const hoursSeen = new Set();
    const statuses = includePending ? ["approved", "pending"] : ["approved"];

    for (const reservation of reservations) {
        if (!statuses.includes(reservation.status) || !reservation.time || !reservation.date) continue;
        if (reservation.date < from || reservation.date >= to) continue;

        const weekday = weekdayOf(reservation.date);
        const start = hm(reservation.time);
        const end = start + (Number(reservation.duration) || 1) * 60;
        const rigsUsed = rigCount(reservation);

        for (let hour = Math.floor(start / 60); hour * 60 < end; hour += 1) {
            totals[weekday] ??= {};
            totals[weekday][hour] = (totals[weekday][hour] || 0) + rigsUsed;
            hoursSeen.add(hour);
        }
    }

    // Cuántas veces aparece cada día de la semana en el rango.
    const span = Math.max(0, daysBetween(from, to));
    const occurrences = Array(7).fill(0);
    for (let i = 0; i < span; i += 1) occurrences[(weekdayOf(from) + i) % 7] += 1;

    const cells = {};
    let max = 0;
    for (const [weekday, byHour] of Object.entries(totals)) {
        cells[weekday] = {};
        for (const [hour, count] of Object.entries(byHour)) {
            const average = Math.round((count / Math.max(1, occurrences[weekday])) * 10) / 10;
            cells[weekday][hour] = average;
            max = Math.max(max, average);
        }
    }

    return { cells, max, hours: [...hoursSeen].sort((a, b) => a - b), weeks: Math.round((span / 7) * 10) / 10 };
}

const STATUS_CSV = {
    pending: "PENDIENTE",
    approved: "APROBADA",
    rejected: "RECHAZADA",
    cancelled: "CANCELADA",
    expired: "VENCIDA",
    payment_pending: "PAGO PENDIENTE",
    payment_failed: "PAGO FALLIDO"
};

function rigNames(reservation) {
    return (reservation.rigs || reservation.simulators || [])
        .map((rig) => (typeof rig === "string" ? rig : rig.name || `${rig.type || "Rig"} ${rig.number ?? ""}`.trim()))
        .join(" + ");
}

function dealName(pricing) {
    const deal = pricing?.appliedDeal;
    if (deal) return deal.kind === "membership" ? `Membresía ${pricing.membershipTier || ""}`.trim() : deal.code ? `${deal.name} (${deal.code})` : deal.name;
    return pricing?.tuesdayPromotionApplied ? "Martes 50%" : "";
}

/* EXPORTAR RESERVAS (CSV para Excel, con BOM). */
export function reservationsCsv(reservations) {
    const lines = [["CODIGO", "FECHA", "HORA", "HORAS", "CLIENTE", "TELEFONO", "CORREO", "SIMULADORES", "ESTADO", "NO-SHOW", "PAGO", "OFERTA", "DESCUENTO", "TOTAL", "ORIGEN"]];
    const sorted = [...reservations].sort(
        (a, b) => String(a.date).localeCompare(String(b.date)) || String(a.time).localeCompare(String(b.time))
    );
    for (const r of sorted) {
        const c = r.customer || {};
        const pricing = r.pricing || {};
        const discount = pricing.appliedDeal?.savings ?? pricing.discount ?? pricing.tuesdayDiscount ?? 0;
        lines.push([
            r.code || r.id,
            r.date ? String(r.date).split("-").reverse().join("/") : "",
            r.time || "",
            r.duration || 1,
            c.name || "",
            c.phone || c.phoneNumber || "",
            c.email || "",
            rigNames(r),
            STATUS_CSV[r.status] || String(r.status || "").toUpperCase(),
            r.noShow === true ? "SI" : "",
            paymentLabel(r.payment),
            dealName(pricing),
            Number(discount || 0).toFixed(2),
            Number(pricing.total ?? r.total ?? 0).toFixed(2),
            r.source === "admin" ? "PANEL" : "SITIO"
        ]);
    }
    return "﻿" + lines.map((line) => line.map(csvCell).join(",")).join("\r\n");
}

/*
 * APROBAR PENDIENTES: las pendientes que no necesitan revisar nada. Las de
 * transferencia se dejan afuera (hay que ver el comprobante una por una).
 */
export function bulkApprovable(reservations) {
    return reservations.filter((r) => r.status === "pending" && methodOf(r) !== "transferencia");
}

export const LOG_ACTIONS = {
    rigsOpen: "ENCENDIÓ LOS SIMULADORES",
    rigsClose: "APAGÓ LOS SIMULADORES",
    rigsSession: "MANDÓ PILOTOS A PISTA",
    lapChallenge: "ELIGIÓ EL RETO DEL MES",
    lapDelete: "BORRÓ UN TIEMPO",
    approve: "APROBÓ",
    approveAll: "APROBÓ EN BLOQUE",
    reject: "RECHAZÓ",
    edit: "EDITÓ",
    delete: "ELIMINÓ",
    create: "CREÓ",
    noShow: "NO-SHOW",
    paid: "COBRÓ",
    unpaid: "QUITÓ EL PAGO",
    cashClose: "CERRÓ LA CAJA",
    refund: "REEMBOLSÓ",
    refundVoid: "QUITÓ REEMBOLSO",
    useStart: "EMPEZÓ CONTADOR",
    useEnd: "TERMINÓ CONTADOR",
    useEdit: "CORRIGIÓ CONTADOR",
    useLink: "VINCULÓ CONTADOR",
    useVoid: "BORRÓ CONTADOR",
    membershipGrant: "DIO MEMBRESÍA",
    membershipExtend: "EXTENDIÓ MEMBRESÍA",
    membershipRevoke: "QUITÓ MEMBRESÍA",
    promoCreate: "CREÓ PROMO",
    promoUpdate: "EDITÓ PROMO",
    promoToggle: "PRENDIÓ/APAGÓ PROMO",
    promoDelete: "BORRÓ PROMO",
    settings: "CAMBIÓ CONFIGURACIÓN",
    changeApprove: "APROBÓ SOLICITUD",
    changeReject: "RECHAZÓ SOLICITUD",
    saleCreate: "REGISTRÓ VENTA",
    saleVoid: "ANULÓ VENTA",
    expenseCreate: "REGISTRÓ GASTO",
    expenseVoid: "ANULÓ GASTO",
    fixedCreate: "CREÓ GASTO FIJO",
    fixedUpdate: "EDITÓ GASTO FIJO",
    fixedDelete: "BORRÓ GASTO FIJO",
    inventoryCreate: "AGREGÓ AL INVENTARIO",
    inventoryMove: "MOVIÓ INVENTARIO",
    inventoryUpdate: "EDITÓ INVENTARIO",
    inventoryDelete: "BORRÓ DEL INVENTARIO",
    accessLink: "VINCULÓ TARJETA",
    accessBlock: "BLOQUEÓ TARJETA",
    accessPin: "BORRÓ PIN",
    accessUpdate: "EDITÓ FICHA DE ACCESO",
    accessManual: "REGISTRÓ ACCESO A MANO",
    accessFix: "CORRIGIÓ TURNO",
    rigCreate: "CREÓ RIG",
    rigUpdate: "EDITÓ RIG",
    rigDelete: "BORRÓ RIG",
    productCreate: "CREÓ PRODUCTO",
    productUpdate: "EDITÓ PRODUCTO",
    productToggle: "ACTIVÓ/DESACTIVÓ PRODUCTO",
    productDelete: "BORRÓ PRODUCTO",
    lockdownCreate: "BLOQUEÓ HORARIO",
    lockdownDelete: "QUITÓ BLOQUEO",
    botSettings: "CAMBIÓ AJUSTES DEL BOT"
};

/*
 * Un registro de adminLog (sin el timestamp, que lo pone quien escribe).
 * target: { type: 'reservation'|'user'|'promo'|'settings'|'sale'|'rig'|'product'|'lockdown', id, label }.
 */
export function logEntry({ action, admin, target = {}, details = "" }) {
    return {
        action: LOG_ACTIONS[action] ? action : "settings",
        adminUid: admin?.uid || null,
        adminEmail: admin?.email || null,
        targetType: target.type || null,
        targetId: target.id ? String(target.id) : null,
        targetLabel: String(target.label || "").slice(0, 120),
        details: String(details || "").slice(0, 300)
    };
}

export function describeLog(entry) {
    return [LOG_ACTIONS[entry.action] || String(entry.action || "").toUpperCase(), entry.targetLabel, entry.details].filter(Boolean).join(" · ");
}

export function filterLog(entries, text) {
    const needle = String(text || "").trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter((entry) =>
        [describeLog(entry), entry.adminEmail, entry.targetId].some((value) => String(value || "").toLowerCase().includes(needle))
    );
}
