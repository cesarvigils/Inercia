/*
 * PROMOS en el panel: validar el formulario, el estado de cada promoción y
 * sus resultados. Lógica pura (ver tests/promo-logic.test.mjs). El precio
 * en sí lo calcula js/pricing-engine.js, igual que el sitio.
 *
 * Se guarda en promotions/{id} con el formato nuevo (ver
 * documentation/promotions.md en la rama main). Una promoción vieja
 * (p. ej. martes-50, formato { dayOfWeek, appliesTo, discountType,
 * discountValue }) se lee igual y, al editarla, se guarda en el formato
 * nuevo.
 */

import { RELEASED_STATUSES } from "./membership-perks.js";
import { PROMO_KINDS, normalizeCode, normalizePromo } from "./pricing-engine.js";
import { netTotal } from "./refund-logic.js";

export const KIND_LABELS = {
    percent: "% DE DESCUENTO",
    price: "PRECIO POR HORA",
    fixed: "DESCUENTO FIJO (L)",
    comboRigs: "COMBO DE SIMULADORES (2x1)",
    comboHours: "COMBO DE HORAS (4x3)"
};

export const DAY_SHORT = ["DOM", "LUN", "MAR", "MIÉ", "JUE", "VIE", "SÁB"];

// Formas rápidas de arrancar una promoción nueva.
export const PRESETS = {
    percent: { name: "Jueves 40%", kind: "percent", value: 40, daysOfWeek: [4] },
    price: { name: "Jueves Premium a L 230", kind: "price", value: 230, daysOfWeek: [4], simulatorTypes: ["premium"] },
    comboRigs: { name: "2x1 en simuladores", kind: "comboRigs", buy: 2, pay: 1 },
    comboHours: { name: "Reservá 4 horas, pagá 3", kind: "comboHours", buy: 4, pay: 3 },
    happyHour: { name: "Happy hour", kind: "percent", value: 30, startTime: "14:00", endTime: "16:00", daysOfWeek: [2, 3, 4, 5] }
};

const LEGACY_FIELDS = ["dayOfWeek", "appliesTo", "discountType", "discountValue", "type"];

export function isLegacyPromo(raw) {
    return LEGACY_FIELDS.some((field) => raw?.[field] !== undefined) && raw?.kind === undefined;
}

/*
 * form: { name, kind, value, buy, pay, daysOfWeek[], startDate, endDate,
 *         startTime, endTime, simulatorType ('all'|'standard'|'premium'),
 *         code, maxUses, maxUsesPerCustomer, active }
 * others: las demás promociones (para no repetir códigos)
 * Devuelve { doc } (campos a guardar, sin timestamps) o { error }.
 */
export function buildPromoPayload(form, { others = [], selfId = null } = {}) {
    const name = String(form.name || "").trim();
    if (!name) return { error: "Ponele un nombre a la promoción." };
    if (name.length > 60) return { error: "El nombre puede tener hasta 60 caracteres." };
    if (!PROMO_KINDS.includes(form.kind)) return { error: "Elegí el tipo de promoción." };

    const doc = { name, kind: form.kind, active: form.active === true };

    const num = (value) => (value === "" || value == null ? NaN : Number(value));

    if (form.kind === "comboRigs" || form.kind === "comboHours") {
        const buy = num(form.buy);
        const pay = num(form.pay);
        if (!Number.isInteger(buy) || !Number.isInteger(pay) || buy < 2 || pay < 1 || pay >= buy || buy > 20) {
            return { error: form.kind === "comboRigs" ? "El combo: reservás 2 a 20 simuladores y pagás menos (2x1, 3x2…)." : "El combo: reservás 2 a 20 horas y pagás menos (4x3, 3x2…)." };
        }
        Object.assign(doc, { buy, pay });
    } else {
        const value = num(form.value);
        if (form.kind === "percent" && !(value > 0 && value <= 100)) return { error: "El descuento va de 1% a 100%." };
        if (form.kind === "price" && !(value >= 0)) return { error: "Poné el precio por hora (L)." };
        if (form.kind === "fixed" && !(value > 0)) return { error: "Poné cuántos lempiras se descuentan." };
        doc.value = Math.round(value * 100) / 100;
    }

    const days = [...new Set((form.daysOfWeek || []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
    if (!days.length) return { error: "Elegí al menos un día." };
    doc.daysOfWeek = days.length === 7 ? [] : days;

    const startDate = form.startDate || "";
    const endDate = form.endDate || "";
    if (startDate && endDate && endDate < startDate) return { error: "La fecha final es anterior a la inicial." };
    doc.startDate = startDate || null;
    doc.endDate = endDate || null;

    const startTime = form.startTime || "";
    const endTime = form.endTime || "";
    if (Boolean(startTime) !== Boolean(endTime)) return { error: "Para un horario (happy hour) poné desde y hasta." };
    if (startTime && endTime <= startTime) return { error: "La hora final tiene que ser después de la inicial." };
    doc.startTime = startTime || null;
    doc.endTime = endTime || null;

    doc.simulatorTypes = form.simulatorType === "standard" || form.simulatorType === "premium" ? [form.simulatorType] : [];

    const typed = String(form.code || "").trim();
    if (typed) {
        const code = normalizeCode(typed);
        if (!code) return { error: "El código: de 3 a 20 letras, números, - o _, sin espacios." };
        const clash = others.find((other) => other.id !== selfId && normalizeCode(other.code) === code);
        if (clash) return { error: `Ese código ya lo usa "${clash.name || clash.id}".` };
        doc.code = code;
    } else {
        doc.code = null;
    }

    for (const key of ["maxUses", "maxUsesPerCustomer"]) {
        const raw = form[key];
        if (raw === "" || raw == null) {
            doc[key] = null;
            continue;
        }
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1) return { error: "Los límites de uso son números enteros (o vacío = sin límite)." };
        doc[key] = n;
    }

    // Lo mismo que va a leer el motor: si no se puede normalizar, algo está mal.
    if (!normalizePromo({ ...doc, active: true })) return { error: "Revisá los valores de la promoción." };

    return { doc };
}

/* El formulario a partir de una promoción guardada (vieja o nueva). */
export function promoFormValues(raw) {
    const promo = normalizePromo(raw, raw?.id) || {};
    return {
        name: promo.name || raw?.name || "",
        kind: promo.kind || "percent",
        value: promo.kind === "comboRigs" || promo.kind === "comboHours" ? "" : promo.value ?? "",
        buy: promo.buy ?? 2,
        pay: promo.pay ?? 1,
        daysOfWeek: promo.daysOfWeek || [0, 1, 2, 3, 4, 5, 6],
        startDate: promo.startDate || "",
        endDate: promo.endDate || "",
        startTime: promo.startTime || "",
        endTime: promo.endTime || "",
        simulatorType: promo.simulatorTypes ? promo.simulatorTypes[0] : "all",
        code: promo.code || "",
        maxUses: promo.maxUses ?? "",
        maxUsesPerCustomer: promo.maxUsesPerCustomer ?? "",
        active: raw?.active === true
    };
}

/* 'on' | 'off' | 'scheduled' (empieza después) | 'ended' (ya terminó) | 'invalid' */
export function promoStatus(raw, today) {
    const promo = normalizePromo(raw, raw?.id);
    if (!promo) return "invalid";
    if (promo.endDate && promo.endDate < today) return "ended";
    if (!promo.active) return "off";
    if (promo.startDate && promo.startDate > today) return "scheduled";
    return "on";
}

export const STATUS_LABELS = {
    on: "ACTIVA",
    off: "APAGADA",
    scheduled: "PROGRAMADA",
    ended: "TERMINADA",
    invalid: "MAL CONFIGURADA"
};

/*
 * Resultados de una promoción a partir de las reservas que la usaron
 * (pricing.appliedDeal.promoId == id): usos vivos, lempiras descontados y
 * lo cobrado en las aprobadas.
 */
export function promoResults(reservations = []) {
    const live = reservations.filter((r) => !RELEASED_STATUSES.includes(r.status));
    const approved = live.filter((r) => r.status === "approved");
    const sum = (list, pick) => Math.round(list.reduce((total, r) => total + (Number(pick(r)) || 0), 0) * 100) / 100;
    return {
        uses: live.length,
        approved: approved.length,
        discounted: sum(live, (r) => r.pricing?.appliedDeal?.savings ?? r.pricing?.discount),
        revenue: sum(approved, netTotal),
        customers: new Set(live.map((r) => r.uid || r.customer?.email || r.id)).size
    };
}
