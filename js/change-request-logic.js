/*
 * js/change-request-logic.js
 *
 * SOLICITUDES: lo que el cliente pidió desde MIS RESERVAS en el sitio
 * (cambiar fecha / hora o cancelar). La crea el sitio
 * (api/_lib/change-requests.js en main) y el panel la aprueba o la rechaza.
 *
 *   changeRequests/{id} = { uid, reservationId, reservationCode,
 *     type: 'reschedule' | 'cancel', requested: { date, time } | null,
 *     note, current: { date, time, duration }, customer: { name,
 *     phoneNumber, email }, status: 'pending' | 'approved' | 'rejected',
 *     createdAt, resolvedAt, resolvedBy, adminNote }
 *
 * Funciones puras (sin Firestore), con pruebas en
 * tests/change-request-logic.test.mjs.
 */

const fdate = (v) => (v ? String(v).split("-").reverse().join("/") : "N/D");

function ftime(value) {
    const [h, m] = String(value || "").split(":").map(Number);
    if (!Number.isFinite(h)) return "";
    const suffix = h >= 12 ? "p. m." : "a. m.";
    return `${h % 12 || 12}:${String(m || 0).padStart(2, "0")} ${suffix}`;
}

export function requestTypeLabel(request) {
    return request?.type === "cancel" ? "CANCELAR" : "CAMBIAR FECHA / HORA";
}

/* "Sáb 12/12 · 5:00 p. m." para la fecha que pide (o "Cancelar"). */
export function requestedLabel(request) {
    if (request?.type === "cancel") return "Cancelar la reserva";
    const wanted = request?.requested;
    if (!wanted?.date) return "N/D";
    return [fdate(wanted.date), ftime(wanted.time)].filter(Boolean).join(" · ");
}

export function currentLabel(request, reservation = null) {
    const source = reservation || request?.current || {};
    const hours = Number(source.duration) || 1;
    return [fdate(source.date), ftime(source.time), `${hours} H`].filter(Boolean).join(" · ");
}

/*
 * ¿Todavía tiene sentido? Si la reserva ya no está pendiente / aprobada (la
 * cancelaron, la rechazaron) o ya pasó, la solicitud solo se puede cerrar.
 * reservation: el documento actual (o null si no se encontró).
 */
export function requestBlocker(request, reservation, today) {
    if (!reservation) return "La reserva ya no existe.";
    if (!["pending", "approved"].includes(reservation.status)) return "La reserva ya no está activa.";
    if (String(reservation.date || "") < today) return "La fecha de la reserva ya pasó.";
    return null;
}

/* Mensaje para mandarle al cliente por WhatsApp con la respuesta. */
export function replyMessage(request, outcome, adminNote = "") {
    const name = request?.customer?.name ? ` ${String(request.customer.name).split(" ")[0]}` : "";
    const code = request?.reservationCode ? ` ${request.reservationCode}` : "";
    if (outcome === "rejected") {
        return `Hola${name}, revisamos tu solicitud para la reserva${code} y no la pudimos aprobar.` +
            (adminNote ? ` ${adminNote}` : "") + " Cualquier cosa, escribinos por acá.";
    }
    if (request?.type === "cancel") {
        return `Hola${name}, cancelamos tu reserva${code} como pediste.`;
    }
    // La hora ya termina en "p. m.": no se agrega otro punto.
    const when = requestedLabel(request).replace(/\.$/, "");
    return `Hola${name}, cambiamos tu reserva${code} a ${when}. Te llega la confirmación por WhatsApp.`;
}

/* Más viejas primero: la que lleva más tiempo esperando va arriba. */
export function sortRequests(list) {
    const ms = (value) => (typeof value?.toMillis === "function" ? value.toMillis() : new Date(value || 0).getTime());
    return [...list].sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
}
