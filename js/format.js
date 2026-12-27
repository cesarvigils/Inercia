/*
 * Formato compartido por todo el panel: plata, fechas, horas, días y
 * estados de una reserva. Antes cada vista tenía su copia (admin.js,
 * refunds-view.js, promos-view.js, change-request-logic.js) y un arreglo
 * en una no llegaba a las otras. Sin DOM ni Firebase: se prueba en Node
 * (tests/format.test.mjs).
 */

export const TIME_ZONE = "America/Tegucigalpa";

export const money = (value) =>
    `L ${Number(value || 0).toLocaleString("es-HN", { minimumFractionDigits: Number.isInteger(Number(value || 0)) ? 0 : 2, maximumFractionDigits: 2 })}`;

/* "2026-12-07" -> "07/12/2026". */
export const fdate = (value) => (value ? String(value).split("-").reverse().join("/") : "N/D");

/* "14:00" -> "2:00 PM". */
export function ftime(value) {
    if (!value) return "N/D";
    const [h, m] = String(value).split(":").map(Number);
    if (!Number.isFinite(h)) return "N/D";
    return `${h % 12 || 12}:${String(m || 0).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}

/* Milisegundos -> "7/12/2026" (fecha local). */
export const fdateMs = (ms) => (ms ? new Date(ms).toLocaleDateString("es-HN") : "N/D");

export const minutesToTime = (minutes) =>
    `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export const DAY_NAMES = ["DOMINGO", "LUNES", "MARTES", "MIÉRCOLES", "JUEVES", "VIERNES", "SÁBADO"];

export function weekdayOf(date) {
    const [y, m, d] = String(date).split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
}

export const dayName = (date) => (date ? DAY_NAMES[weekdayOf(date)] || "" : "");

export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/* Timestamp de Firestore, Date, número o texto -> Date (o null). */
export const toDate = (value) => (value?.toDate ? value.toDate() : value ? new Date(value) : null);

/*
 * Hoy en Honduras ("2026-12-07"), igual que el sitio: el panel no depende
 * del reloj ni de la zona de la computadora del admin.
 */
export function todayIn(now = new Date(), timeZone = TIME_ZONE) {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
            .formatToParts(now)
            .map((p) => [p.type, p.value])
    );
    return `${parts.year}-${parts.month}-${parts.day}`;
}

export const RESERVATION_STATUS_LABELS = {
    pending: "PENDIENTE",
    approved: "APROBADA",
    rejected: "RECHAZADA",
    cancelled: "CANCELADA",
    payment_pending: "PAGO PENDIENTE"
};

export const statusLabel = (reservation) =>
    reservation?.noShow === true
        ? "NO-SHOW"
        : RESERVATION_STATUS_LABELS[reservation?.status] || String(reservation?.status || "N/D").toUpperCase();

/* Método de pago de una reserva, venga como texto o como objeto. */
export const paymentMethodOf = (reservation) =>
    String(typeof reservation?.payment === "string" ? reservation.payment : reservation?.payment?.method || "").toLowerCase();

export const reservationTotal = (reservation) => Number(reservation?.pricing?.total ?? reservation?.total ?? 0) || 0;

/* "14:00" -> "2:00 p. m.", como lo escribe el sitio (mensajes al cliente). */
export function ftimeCustomer(value) {
    const [h, m] = String(value || "").split(":").map(Number);
    if (!Number.isFinite(h)) return "";
    return `${h % 12 || 12}:${String(m || 0).padStart(2, "0")} ${h >= 12 ? "p. m." : "a. m."}`;
}
