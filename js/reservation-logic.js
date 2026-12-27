/*
 * Lógica pura del panel de reservas: precios (con js/pricing-engine.js, el
 * mismo motor que cobra el sitio), ids de reservationLocks y los payloads
 * que se escriben en Firestore.
 *
 * Vive fuera de js/admin.js a propósito: admin.js toca el DOM y el SDK de
 * Firebase apenas se importa, así que nada de lo que hay adentro se puede
 * ejecutar en Node. Todo lo de este archivo es determinístico y sin
 * dependencias, que es lo que hace posible probarlo en tests/.
 */

import { normalizePromo, priceBooking, promoRunsOn } from "./pricing-engine.js";

// Los mismos que DEFAULT_CONFIG.prices en api/_lib/reservations.js (sitio).
export const DEFAULT_PRICES = {
    standard: 200,
    premium: 400
};

export const LOCK_SLOT_MINUTES = 30;

export const EDITABLE_PAYMENT_METHODS = [
    "efectivo",
    "transferencia",
    "tarjeta"
];

// Solo pending y approved se pueden editar: una reserva de PayPal se
// aprueba sola al capturarse el pago y puede necesitar la misma
// corrección que una pendiente. Una rejected ya no cuenta para el
// calendario ni para disponibilidad.
export const EDITABLE_STATUSES = ["pending", "approved"];

export function normalizeRigType(value) {
    return String(value || "")
        .trim()
        .toLowerCase() === "premium"
        ? "premium"
        : "standard";
}

export function rigNumber(rig) {
    const type = normalizeRigType(rig.type);

    // Primero usamos number si existe.
    if (rig.number != null) {
        return Number(rig.number);
    }

    // Si el order global es 1-10:
    // Standard 1-8
    // Premium 9-10 -> Premium 1-2
    if (rig.order != null) {
        const order = Number(rig.order);

        if (type === "premium" && order > 8) {
            return order - 8;
        }

        return order;
    }

    // Último fallback: sacar número del nombre.
    const match = String(rig.name || "").match(/\d+/);

    return match
        ? Number(match[0])
        : 0;
}

export function displayRigName(rig) {
    const type = normalizeRigType(rig.type);
    const number = rigNumber(rig);

    return `${type === "premium" ? "Premium" : "Standard"} ${number}`;
}

export function rigPricePerHour(rig) {
    const type = normalizeRigType(rig.type);

    return Number(rig.pricePerHour ?? DEFAULT_PRICES[type]);
}

/*
 * ¿Cambió algo que mueve el precio? (fecha, hora, duración o simuladores)
 */
export function pricingChanged(reservation, { date, time, duration, rigIds = [] }) {
    const before = [...new Set((reservation?.rigs || []).map((rig) => String(typeof rig === "string" ? rig : rig?.id || rig?.rigId)))].sort();
    const after = [...new Set(rigIds.map(String))].sort();
    return (
        reservation?.date !== date ||
        reservation?.time !== time ||
        Number(reservation?.duration || 1) !== Number(duration) ||
        before.join("|") !== after.join("|")
    );
}

/*
 * Promociones que el panel aplica solo: activas, sin código y sin límite de
 * usos (el panel no cuenta usos; esas las cobra el sitio).
 */
export function panelPromotions(promotions = []) {
    return promotions.filter((promo) => promo?.active && !promo.code && !promo.maxUses && !promo.maxUsesPerCustomer);
}

/*
 * El precio de NUEVA RESERVA y EDITAR RESERVA, con el mismo motor que el
 * sitio (js/pricing-engine.js): una sola oferta, la que más ahorra.
 *
 *   rigs, selectedIds   los simuladores del formulario y los marcados
 *   prices              { standard, premium } de CONFIGURACIÓN
 *   promotions          todas las de Firestore, normalizadas
 *   tuesday             settings.tuesdayPromotion !== false
 *   membership          { tier, freeHoursLeft } o null
 *   original            al editar: la reserva como está guardada
 *
 * Al editar se respeta el trato original:
 *   - si no cambió fecha, hora, duración ni simuladores, el precio guardado
 *     queda igual (kept: true);
 *   - si cambió, se recalcula, y la promoción que tenía (aunque tenga
 *     código, límite o ya no esté activa) sigue contando si aplica a la
 *     reserva nueva. La membresía la pasa quien llama, con las horas gratis
 *     que le quedan sin contar esta reserva.
 *
 * Devuelve { pricing, selectedRigs, kept }.
 */
export function quoteReservation({
    rigs = [],
    selectedIds = [],
    duration = 1,
    date,
    time,
    prices = DEFAULT_PRICES,
    promotions = [],
    tuesday = true,
    membership = null,
    original = null
} = {}) {
    const ids = new Set(selectedIds.map(String));
    const selectedRigs = rigs.filter((rig) => ids.has(String(rig.id)));
    const hours = Number(duration) || 1;

    if (
        original &&
        original.pricing?.total != null &&
        !pricingChanged(original, { date, time, duration: hours, rigIds: selectedRigs.map((rig) => rig.id) })
    ) {
        return { pricing: original.pricing, selectedRigs, kept: true };
    }

    const list = panelPromotions(promotions);
    let code = null;

    const deal = original?.pricing?.appliedDeal;
    if (deal?.kind === "promo" && deal.promoId) {
        const own = promotions.find((promo) => promo.id === deal.promoId);
        if (own) {
            const honored = { ...own, active: true, maxUses: null, maxUsesPerCustomer: null };
            if (promoRunsOn(honored, date)) {
                list.push(honored);
                code = honored.code;
            }
        }
    }

    const pricing = priceBooking({
        rigs: selectedRigs.map((rig) => ({ id: rig.id, type: normalizeRigType(rig.type) })),
        duration: hours,
        date,
        time,
        prices,
        promotions: list,
        code,
        tuesday,
        membership
    });

    return { pricing, selectedRigs, kept: false };
}

/* Lo que se muestra junto al total ("MARTES 50%", "2X1", "MEMBRESÍA GOLD · 2 H GRATIS"). */
export function dealLabel(pricing) {
    const deal = pricing?.appliedDeal;
    if (deal) {
        if (deal.kind === "membership") {
            return [
                `MEMBRESÍA ${String(pricing.membershipTier || "").toUpperCase()}`,
                pricing.membershipFreeHours ? `${pricing.membershipFreeHours} H GRATIS` : "",
                pricing.membershipDiscount ? `${pricing.membershipDiscountPercent}%` : ""
            ].filter(Boolean).join(" · ");
        }
        return String(deal.code ? `${deal.name} (${deal.code})` : deal.name).toUpperCase();
    }
    // Reservas viejas del panel (antes de appliedDeal).
    if (pricing?.tuesdayPromotionApplied) return "MARTES 50%";
    return "";
}

/* Las promociones de Firestore (docs crudos) listas para el motor. */
export function normalizePromotions(docs = []) {
    return docs.map((doc) => normalizePromo(doc, doc.id)).filter(Boolean);
}

// El array `rigs` congelado dentro de la reserva: guarda nombre, tipo,
// número y precio del momento, para que editar un rig después no cambie
// reservas ya hechas.
export function buildReservationRigs(selectedRigs = []) {
    return selectedRigs.map((rig) => ({
        id: rig.id,
        rigId: rig.id,
        name: displayRigName(rig),
        type: normalizeRigType(rig.type),
        number: rigNumber(rig),
        pricePerHour: rigPricePerHour(rig)
    }));
}

/*
 * Helpers de reservationLocks — espejan hm()/slotIds()/isLockActive()/
 * expiresAt() de api/_lib/reservations.js del sitio principal exactamente
 * (mismo formato de id, mismo tamaño de slot, misma expiración) para que
 * un lock creado de cualquier lado lo entienda el otro.
 */
export function hm(value) {
    const [h, m] = String(value).split(":").map(Number);
    return h * 60 + m;
}

export function slotIds(date, start, end, rigId) {
    const out = [];
    for (let m = start; m < end; m += LOCK_SLOT_MINUTES) {
        out.push(`${date}_${String(Math.floor(m / 60)).padStart(2, "0")}${String(m % 60).padStart(2, "0")}_${rigId}`);
    }
    return out;
}

// Misma regla que expiresAt() en api/_lib/reservations.js: ~6h después de
// la hora de inicio de la reserva, no 6h desde ahora.
export function lockExpiresAtDate(date, time) {
    const [y, m, d] = String(date).split("-").map(Number);
    const [h, mi] = String(time).split(":").map(Number);
    return new Date(Date.UTC(y, m - 1, d, h + 6, mi));
}

export function isLockSnapshotActive(snapshot) {
    if (!snapshot.exists()) return false;
    const expiry = snapshot.data()?.expiresAt;
    if (expiry && typeof expiry.toMillis === "function" && expiry.toMillis() < Date.now()) return false;
    return true;
}

/*
 * [inicio, fin) en minutos que la reserva de verdad ocupa. Si su contador
 * terminó antes de tiempo, `freedFrom` ("17:30") dice desde cuándo quedó
 * libre el simulador (ver endSession en use-writes.js).
 */
export function bookedWindow(reservation) {
    const start = hm(reservation.time);
    const end = start + (Number(reservation.duration) || 1) * 60;
    return [start, reservation.freedFrom ? Math.max(start, Math.min(end, hm(reservation.freedFrom))) : end];
}

/* ¿Sigue valiendo lo que se liberó? Sí, mientras no se mueva ni se alargue. */
const staysFreed = (reservation, date, time, duration) =>
    Boolean(reservation?.freedFrom) && reservation.date === date && reservation.time === time && (Number(duration) || 1) <= (Number(reservation.duration) || 1);

export function canEditReservation(status) {
    return EDITABLE_STATUSES.includes(status);
}

export function currentPaymentMethod(reservation) {
    return typeof reservation?.payment === "string"
        ? reservation.payment
        : reservation?.payment?.method || "efectivo";
}

/*
 * Opciones del <select> MÉTODO DE PAGO al editar. Una reserva pagada por
 * PayPal (o cualquier otro método que el formulario no ofrece) no está en
 * EDITABLE_PAYMENT_METHODS; sin esta opción de respaldo el <select> cae en
 * la primera opción (EFECTIVO) sin marcarla, y guardar sin tocar el campo
 * le cambiaría el método de pago real a "efectivo" en silencio.
 */
export function paymentOptionsFor(currentPayment) {
    const options = EDITABLE_PAYMENT_METHODS.map((method) => ({
        value: method,
        label: method.toUpperCase(),
        selected: method === currentPayment
    }));

    if (!EDITABLE_PAYMENT_METHODS.includes(currentPayment)) {
        options.push({
            value: currentPayment,
            label: String(currentPayment).toUpperCase(),
            selected: true
        });
    }

    return options;
}

/*
 * Todo lo que necesita saber la transacción que crea una reserva manual:
 * qué locks hay que revisar y crear, y el array de rigs congelado.
 */
export function planManualReservation({ date, time, duration, selectedRigs = [] }) {
    const start = hm(time);
    const end = start + (Number(duration) || 1) * 60;
    const reservationRigs = buildReservationRigs(selectedRigs);

    const lockIds = reservationRigs.flatMap(
        (rig) => slotIds(date, start, end, rig.id)
    );

    return { start, end, lockIds, reservationRigs };
}

/*
 * Reconcilia los reservationLocks viejos contra los nuevos: solo se
 * revisan (y pueden bloquear el guardado) los slots que la reserva NO
 * tenía ya — los que se mantienen entre el horario viejo y el nuevo no se
 * tocan, y los que ya no hacen falta se liberan.
 */
export function planReservationEdit({ reservation, currentRigIds = [], date, time, duration, selectedRigs = [] }) {
    const start = hm(time);
    const keepsFreed = staysFreed(reservation, date, time, duration);
    const fullEnd = start + (Number(duration) || 1) * 60;
    const end = keepsFreed ? Math.min(fullEnd, bookedWindow(reservation)[1]) : fullEnd;

    const [oldStart, oldEnd] = bookedWindow(reservation);

    const oldLockIds = new Set(
        [...currentRigIds].flatMap(
            (rigId) => slotIds(reservation.date, oldStart, oldEnd, rigId)
        )
    );

    const reservationRigs = buildReservationRigs(selectedRigs);

    const newLockIds = new Set(
        reservationRigs.flatMap(
            (rig) => slotIds(date, start, end, rig.id)
        )
    );

    return {
        start,
        end,
        keepsFreed,
        reservationRigs,
        idsToRelease: [...oldLockIds].filter((id) => !newLockIds.has(id)),
        idsToCheck: [...newLockIds].filter((id) => !oldLockIds.has(id))
    };
}

export function slotTakenError() {
    return Object.assign(
        new Error("Uno de esos simuladores ya está reservado para ese horario."),
        { code: "slot-taken" }
    );
}

// "10:00" -> "10AM-11AM": la etiqueta de cada fila de la columna HORA del
// calendario, que muestra la hora completa y no solo cuándo empieza.
export function hourRangeLabel(time) {
    const start = Math.floor(hm(time) / 60);
    const label = (h) => `${h % 12 || 12}${h % 24 >= 12 ? "PM" : "AM"}`;

    return `${label(start)}-${label(start + 1)}`;
}

/*
 * Qué simuladores ya están tomados por OTRAS reservas en ese horario, para
 * que EDITAR RESERVA los muestre deshabilitados. Cuenta solo pending y
 * approved (las mismas que dibuja el calendario) y compara rangos, así que
 * una reserva de 2 horas que empieza antes también bloquea.
 *
 * Los simuladores que la reserva editada ya tiene (`currentRigIds`) solo
 * cuentan como tomados en la parte del horario nuevo que la reserva no
 * cubría antes, igual que planReservationEdit solo revisa los locks
 * nuevos: sus propios lugares siempre siguen elegibles.
 *
 * `hasRig` es el mismo matcher del calendario en admin.js (por id, o por
 * tipo + número en reservas viejas). La transacción de saveReservationEdit
 * sigue revisando reservationLocks al guardar; esto solo evita elegir un
 * simulador que ya se sabe ocupado.
 */
export function takenRigIds({ reservation, currentRigIds = [], reservations = [], date, time, duration, rigs = [], hasRig }) {
    const start = hm(time);
    let end = start + (Number(duration) || 1) * 60;
    if (staysFreed(reservation, date, time, duration)) end = Math.min(end, bookedWindow(reservation)[1]);

    // Los tramos de [start, end) que la reserva editada no tenía ya.
    let newRanges = [[start, end]];
    if (reservation?.time && reservation.date === date) {
        const [oldStart, oldEnd] = bookedWindow(reservation);
        newRanges = [[start, Math.min(end, oldStart)], [Math.max(start, oldEnd), end]]
            .filter(([from, to]) => from < to);
    }

    const others = reservations.filter((other) =>
        other.id !== reservation?.id &&
        other.date === date &&
        EDITABLE_STATUSES.includes(other.status) &&
        other.time
    );

    const own = new Set([...currentRigIds].map(String));

    return new Set(
        rigs
            .filter((rig) => {
                const ranges = own.has(String(rig.id)) ? newRanges : [[start, end]];

                return others.some((other) => {
                    const [otherStart, otherEnd] = bookedWindow(other);
                    return otherStart < otherEnd && hasRig(other, rig) &&
                        ranges.some(([from, to]) => otherStart < to && from < otherEnd);
                });
            })
            .map((rig) => rig.id)
    );
}


/*
 * CLIENTE en EDITAR RESERVA: nombre, teléfono y correo.
 *
 * El bot de WhatsApp lee customer.phoneNumber antes que customer.phone,
 * así que al cambiar el número se guardan los dos (si no, el bot seguiría
 * usando el viejo). Si el mensaje de WhatsApp de esta reserva había
 * fallado (casi siempre por un número malo), vuelve a la cola del bot.
 *
 * Devuelve { set, remove } (remove = campos a borrar con deleteField) o
 * { error }.
 */
export function planCustomerUpdate(reservation, { name, phone, email } = {}) {
    const current = reservation?.customer || {};
    const cleanName = String(name ?? '').trim();
    const cleanPhone = String(phone ?? '').trim();
    const cleanEmail = String(email ?? '').trim();

    if (!cleanName) return { error: 'El nombre del cliente no puede quedar vacío.' };

    const digits = cleanPhone.replace(/\D/g, '');
    if (cleanPhone && (digits.length < 8 || digits.length > 15)) {
        return { error: 'Revisá el teléfono: tiene que tener entre 8 y 15 dígitos (ej. 9999-8888 o +504 9999-8888).' };
    }

    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        return { error: 'Revisá el correo del cliente.' };
    }

    const set = {};
    const remove = [];
    const oldPhone = String(current.phoneNumber || current.phone || '').trim();
    const phoneChanged = cleanPhone !== oldPhone;

    if (cleanName !== String(current.name || '')) set['customer.name'] = cleanName;
    if (cleanEmail !== String(current.email || '')) set['customer.email'] = cleanEmail || null;

    if (phoneChanged) {
        set['customer.phone'] = cleanPhone || null;
        set['customer.phoneNumber'] = cleanPhone || null;

        const whatsapp = reservation?.confirmation?.whatsapp || {};
        const requeue = [];
        if (reservation?.status === 'pending' && whatsapp.pendingStatus === 'failed') requeue.push('pendingStatus');
        if (reservation?.status === 'approved' && whatsapp.approvedStatus === 'failed') requeue.push('approvedStatus');

        if (cleanPhone) {
            for (const field of requeue) {
                const base = `confirmation.whatsapp.${field}`;
                set[base] = 'pending';
                remove.push(...['Error', 'Attempts', 'RetryAt', 'FailedAt', 'ClaimedAt'].map((suffix) => `${base}${suffix}`));
            }
        }
    }

    return { set, remove, phoneChanged };
}

/*
 * Locks (reservationLocks) que tiene una reserva, para liberarlos al
 * eliminarla. rigIds: los rigs del calendario que tiene la reserva.
 */
export function reservationLockIds(reservation, rigIds = []) {
    if (!reservation?.date || !reservation?.time) return [];
    const start = hm(reservation.time);
    const end = start + (Number(reservation.duration) || 1) * 60;
    return [...new Set(rigIds.filter(Boolean))].flatMap((rigId) => slotIds(reservation.date, start, end, rigId));
}
