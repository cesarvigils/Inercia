/*
 * INVENTARIO > PCS y PLAN DE MEJORAS, sin DOM ni Firebase (tests/pc-logic.test.mjs).
 *
 * Viven en la misma colección que el resto del inventario, con las mismas
 * reglas (por eso llevan `quantity`):
 *
 *   inventory/{id}      { kind: "pc", quantity: 1, name, cpu, ghz, ram, ramSpeed, gpu, vram,
 *                         disk, diskUsed, board, change, note, upgrades[], recent[] }
 *   inventory/pc-plan   { kind: "plan", quantity: 0, reserve, freeGoal, cap, months[], notes[] }
 *
 *   upgrades[]  { id, month: "2027-01", area, part, optional, qty, price, spent, status, ref, url, note }
 *   months[]    { month, pc, priority, phase, action }
 */

import { csvCell } from "./sales-logic.js";

export const PLAN_ID = "pc-plan";

/* La leyenda de colores del Sheets. */
export const CHANGES = {
    "": "NADA POR AHORA",
    total: "REEMPLAZO TOTAL",
    mayor: "REEMPLAZO MAYOR (2 O MÁS PIEZAS)",
    gpu: "CAMBIO DE GPU",
    ram: "CAMBIO DE RAM",
    cpu: "CAMBIO DE CPU",
    placa: "CAMBIO DE MOTHERBOARD",
    disco: "MEJORA DE DISCO"
};

export const PART_STATUS = { pendiente: "PENDIENTE", comprado: "COMPRADO", instalado: "INSTALADO", descartado: "DESCARTADO" };
export const PART_AREAS = ["CPU", "GPU", "RAM", "SSD", "Placa madre", "Fuente", "Gabinete", "Servicio", "Otro"];

const RECENT = 15;
const text = (value, max) => String(value ?? "").trim().slice(0, max);

/* "" -> null, "3.6" -> 3.6, "abc" o negativo -> undefined (no sirve). */
function amount(value, max = 1_000_000) {
    const raw = String(value ?? "").trim().replace(",", ".");
    if (!raw) return null;
    const number = Number(raw);
    return Number.isFinite(number) && number >= 0 && number <= max ? Math.round(number * 100) / 100 : undefined;
}

export const splitInventory = (docs) => ({
    items: docs.filter((x) => !x.kind),
    pcs: docs.filter((x) => x.kind === "pc").sort((a, b) => String(a.name).localeCompare(String(b.name), "es", { numeric: true })),
    plan: docs.find((x) => x.id === PLAN_ID) || null
});

const SPECS = [
    ["name", "NOMBRE"], ["cpu", "PROCESADOR"], ["ghz", "GHZ"], ["ram", "RAM", " GB"], ["ramSpeed", "VELOCIDAD DE RAM", " MT/s"], ["gpu", "GPU"], ["vram", "VRAM", " GB"],
    ["disk", "DISCO", " GB"], ["diskUsed", "DISCO USADO", " GB"], ["board", "PLACA"], ["note", "FALTA MEJORAR"]
];
const NUMBERS = { ghz: "Los GHz", ram: "La RAM", ramSpeed: "La velocidad de la RAM", vram: "La VRAM", disk: "El disco", diskUsed: "Lo usado del disco" };

/* Lo escrito en la ficha -> { doc } o { error }. */
export function buildPc(form, others = []) {
    const doc = { name: text(form.name, 60), cpu: text(form.cpu, 80), gpu: text(form.gpu, 80), board: text(form.board, 80), note: text(form.note, 400), change: form.change || "" };
    if (!doc.name) return { error: "Ponele un nombre a la PC." };
    if (others.some((x) => String(x.name).toLowerCase() === doc.name.toLowerCase())) return { error: `Ya hay una PC que se llama ${doc.name}.` };
    if (!Object.hasOwn(CHANGES, doc.change)) return { error: "Elegí qué necesita." };
    for (const [key, label] of Object.entries(NUMBERS)) {
        doc[key] = amount(form[key]);
        if (doc[key] === undefined) return { error: `${label}: poné solo el número.` };
    }
    if (doc.diskUsed !== null && doc.disk === null) return { error: "Poné también cuánto disco tiene." };
    if (doc.diskUsed > doc.disk) return { error: "No puede haber más disco usado del que tiene." };
    return { doc };
}

/* Qué cambió en la ficha: "RAM: 8 GB → 16 GB". */
export function pcChanges(before, after) {
    const show = (value, unit = "") => (value === null || value === undefined || value === "" ? "sin dato" : `${value}${unit}`);
    const list = SPECS.filter(([key]) => (before[key] ?? "") !== (after[key] ?? "")).map(([key, label, unit]) => `${label}: ${show(before[key], unit)} → ${show(after[key], unit)}`);
    if ((before.change || "") !== after.change) list.push(`NECESITA: ${CHANGES[before.change || ""] || "?"} → ${CHANGES[after.change]}`);
    return list;
}

export const addRecent = (pc, what, { by, at }) => [{ what: text(what, 400), by: by || null, at }, ...(pc?.recent || [])].slice(0, RECENT);

/* { free, used: 0..100, low } o null si no se sabe. `goal` = % libre que se quiere. */
export function diskOf(pc, goal = 15) {
    if (!pc.disk || pc.diskUsed === null || pc.diskUsed === undefined) return null;
    const free = Math.round((pc.disk - pc.diskUsed) * 100) / 100;
    return { free, used: Math.round((pc.diskUsed / pc.disk) * 1000) / 10, low: (free / pc.disk) * 100 < goal };
}

/* ---------- compras ---------- */

export function buildUpgrade(form) {
    const doc = {
        month: String(form.month || ""), area: text(form.area, 40), part: text(form.part, 120), optional: Boolean(form.optional),
        qty: amount(form.qty, 100), price: amount(form.price), spent: amount(form.spent), status: form.status || "pendiente",
        ref: text(form.ref, 80), url: text(form.url, 400), note: text(form.note, 400)
    };
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(doc.month)) return { error: "Elegí el mes." };
    if (!doc.part) return { error: "Escribí qué hay que comprar." };
    if (!Number.isInteger(doc.qty) || doc.qty < 1) return { error: "La cantidad tiene que ser 1 o más." };
    if (doc.price === undefined || doc.price === null) return { error: "Poné el precio (0 si no cuesta)." };
    if (doc.spent === undefined) return { error: "Lo que se gastó: poné solo el número." };
    if (!Object.hasOwn(PART_STATUS, doc.status)) return { error: "Elegí el estado." };
    if (doc.url && !/^https:\/\/\S+$/.test(doc.url)) return { error: "El link tiene que empezar con https://" };
    return { doc };
}

const cents = (value) => Math.round(value * 100) / 100;
export const estimateOf = (u) => cents((Number(u.qty) || 0) * (Number(u.price) || 0));
export const allUpgrades = (pcs) => pcs.flatMap((pc) => (pc.upgrades || []).map((u) => ({ ...u, pcId: pc.id, pcName: pc.name })));

/* Una fila por mes, con lo mismo que calculaba el Sheets. Lo descartado no suma. */
export function planMonths(pcs, plan) {
    const upgrades = allUpgrades(pcs);
    const info = plan?.months || [];
    const reserve = (Number(plan?.reserve) || 0) / 100;
    const cap = Number(plan?.cap) || 0;
    let running = 0;
    return [...new Set([...info, ...upgrades].map((x) => x.month))].sort().map((month) => {
        const parts = upgrades.filter((u) => u.month === month);
        const live = parts.filter((u) => u.status !== "descartado");
        const sum = (list) => cents(list.reduce((total, u) => total + estimateOf(u), 0));
        const base = sum(live.filter((u) => !u.optional));
        const optional = sum(live.filter((u) => u.optional));
        const extra = cents((base + optional) * reserve);
        const total = cents(base + optional + extra);
        running = cents(running + total);
        const spent = parts.some((u) => u.spent !== null && u.spent !== undefined) ? cents(parts.reduce((all, u) => all + (Number(u.spent) || 0), 0)) : null;
        const found = info.find((x) => x.month === month);
        const names = [...new Set(parts.map((u) => u.pcName))].join(", ");
        return { month, pc: found?.pc || names, priority: found?.priority || "", phase: found?.phase || "", action: found?.action || "", parts, base, optional, extra, total, running, spent, over: cap ? Math.max(0, cents(total - cap)) : 0 };
    });
}

export function planTotals(rows, plan) {
    const add = (key) => cents(rows.reduce((sum, row) => sum + (row[key] || 0), 0));
    const base = add("base");
    return { base, optional: add("optional"), total: add("total"), baseTotal: cents(base * (1 + (Number(plan?.reserve) || 0) / 100)), spent: add("spent") };
}

/* La próxima compra pendiente de una PC. */
export const nextUpgrade = (pc) =>
    (pc.upgrades || []).filter((u) => u.status === "pendiente").sort((a, b) => a.month.localeCompare(b.month))[0] || null;

const MONTHS = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"];
export const monthLabel = (month) => `${MONTHS[Number(String(month).slice(5)) - 1] || month} ${String(month).slice(0, 4)}`;

const csv = (lines) => `\uFEFF${lines.map((line) => line.map(csvCell).join(",")).join("\r\n")}`;

export function pcsCsv(pcs) {
    const lines = [["PC", "PROCESADOR", "GHZ", "RAM GB", "RAM MT/S", "GPU", "VRAM GB", "DISCO GB", "USADO GB", "LIBRE GB", "PLACA", "NECESITA", "FALTA MEJORAR"]];
    for (const x of pcs) lines.push([x.name, x.cpu, x.ghz ?? "", x.ram ?? "", x.ramSpeed ?? "", x.gpu, x.vram ?? "", x.disk ?? "", x.diskUsed ?? "", diskOf(x)?.free ?? "", x.board, x.change ? CHANGES[x.change] : "", x.note]);
    return csv(lines);
}

export function planCsv(pcs) {
    const lines = [["MES", "PC", "CATEGORIA", "QUE", "TIPO", "CANTIDAD", "PRECIO", "ESTIMADO", "GASTO REAL", "ESTADO", "REFERENCIA", "LINK", "NOTA"]];
    for (const u of allUpgrades(pcs).sort((a, b) => a.month.localeCompare(b.month))) {
        lines.push([u.month, u.pcName, u.area, u.part, u.optional ? "SOLO SI HACE FALTA" : "BASE", u.qty, u.price, estimateOf(u), u.spent ?? "", PART_STATUS[u.status], u.ref, u.url, u.note]);
    }
    return csv(lines);
}
