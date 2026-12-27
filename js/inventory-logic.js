/*
 * INVENTARIO, sin DOM ni Firebase (tests/inventory-logic.test.mjs).
 *
 *   inventory/{id} { name, area, quantity, minimum, place, productId, recent[], createdBy… }
 *
 * `recent` son los últimos movimientos, dentro del mismo artículo: verlos no
 * lee nada más de la base. El registro completo queda en ACTIVIDAD.
 */

import { csvCell } from "./sales-logic.js";

export const AREAS = {
    equipo: "EQUIPO",
    repuestos: "REPUESTOS",
    venta: "PARA VENDER",
    limpieza: "LIMPIEZA",
    otros: "OTROS"
};
export const areaLabel = (area) => AREAS[area] || AREAS.otros;

/* Los que se eligen a mano. Los demás los pone el panel solo. */
export const REASONS = {
    in: { compra: "COMPRA", devuelto: "LO DEVOLVIERON", otro: "OTRO" },
    out: { uso: "SE USÓ", danado: "SE DAÑÓ", perdido: "SE PERDIÓ", otro: "OTRO" }
};
const REASON_LABELS = { ...REASONS.in, ...REASONS.out, conteo: "CONTEO", alta: "CANTIDAD INICIAL", venta: "VENTA", anulada: "ANULACIÓN" };
export const reasonLabel = (reason) => REASON_LABELS[reason] || "OTRO";

const RECENT = 15;
const MAX = 100_000;
const whole = (value) => {
    const text = String(value ?? "").trim();
    return /^\d+$/.test(text) && Number(text) <= MAX ? Number(text) : null;
};

export const mustBuy = (item) => Number(item.minimum) > 0 && Number(item.quantity) <= Number(item.minimum);

/* Lo escrito en el formulario -> { doc } o { error }. La cantidad solo se pide al crearlo. */
export function buildItem(form, { isNew = false } = {}) {
    const name = String(form.name || "").trim().slice(0, 80);
    if (!name) return { error: "Ponele un nombre." };
    if (!Object.hasOwn(AREAS, form.area)) return { error: "Elegí un área." };
    const minimum = whole(form.minimum || 0);
    if (minimum === null) return { error: "El mínimo tiene que ser un número entero." };
    const quantity = whole(form.quantity);
    if (isNew && quantity === null) return { error: "Poné cuántos hay, en números enteros." };
    return {
        doc: {
            name,
            area: form.area,
            minimum,
            place: String(form.place || "").trim().slice(0, 60),
            productId: (form.area === "venta" && form.productId) || null,
            ...(isNew && { quantity })
        }
    };
}

/* ENTRÓ / SALIÓ / CONTEO -> { change } o { error }. */
export function parseMove({ kind, amount, reason }, quantity) {
    const number = whole(amount);
    if (number === null) return { error: "Poné la cantidad, en números enteros." };
    if (kind === "count") return number === quantity ? { error: "Ya dice esa cantidad." } : { count: number, reason: "conteo" };
    if (number === 0) return { error: "Poné la cantidad." };
    if (!Object.hasOwn(REASONS[kind] || {}, reason)) return { error: "Elegí el motivo." };
    if (kind === "out" && number > quantity) return { error: `Solo hay ${quantity}. Si contaste más, usá CONTEO.` };
    return { change: kind === "in" ? number : -number, reason };
}

/*
 * El artículo después de un movimiento. Nunca baja de 0: si se vende algo
 * que según el panel no había, `change` es lo que de verdad se descontó.
 */
export function applyMove(item, { change = 0, count = null, reason, note = "", by = null, at }) {
    const before = Number(item.quantity) || 0;
    const quantity = Math.max(0, count ?? before + change);
    const move = { change: quantity - before, after: quantity, reason, note: String(note || "").trim().slice(0, 120), by, at };
    return { quantity, change: move.change, recent: [move, ...(item.recent || [])].slice(0, RECENT) };
}

/* area "" = todas, "comprar" = lo que está en el mínimo. Primero lo que hay que comprar. */
export function filterItems(items, { area = "", text = "" } = {}) {
    const needle = text.trim().toLowerCase();
    return items
        .filter((x) => (area === "comprar" ? mustBuy(x) : !area || (Object.hasOwn(AREAS, x.area) ? x.area : "otros") === area))
        .filter((x) => !needle || `${x.name} ${x.place || ""}`.toLowerCase().includes(needle))
        .sort((a, b) => mustBuy(b) - mustBuy(a) || String(a.name).localeCompare(String(b.name), "es"));
}

export function inventoryCsv(items) {
    const lines = [["ARTICULO", "AREA", "DONDE", "HAY", "MINIMO", "COMPRAR"]];
    for (const x of items) lines.push([x.name, areaLabel(x.area), x.place || "", x.quantity, x.minimum || "", mustBuy(x) ? "SI" : ""]);
    return `\uFEFF${lines.map((line) => line.map(csvCell).join(",")).join("\r\n")}`;
}
