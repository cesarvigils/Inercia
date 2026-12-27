/*
 * GASTOS, sin DOM ni Firebase (tests/expense-logic.test.mjs).
 *
 *   expenses/{id}       { date, description, category, amount, paymentMethod,
 *                         fromCash, supplier, note, fixedId, createdBy… }
 *   fixedExpenses/{id}  { name, category, amount, day, paymentMethod }
 *
 * Un gasto cuenta en el mes de su `date` (el día que se pagó). Como las
 * ventas, no se borra: se ANULA y deja de sumar. Un gasto FIJO es solo el
 * recordatorio de cada mes; al pagarlo se crea un gasto con su `fixedId`.
 */

import { fdate, todayIn } from "./format.js";
import { csvCell, paymentLabel } from "./sales-logic.js";

export const EXPENSE_CATEGORIES = {
    renta: "ALQUILER",
    servicios: "LUZ, AGUA E INTERNET",
    sueldos: "SUELDOS",
    equipo: "EQUIPO Y REPARACIONES",
    producto: "SNACKS Y BEBIDAS",
    publicidad: "PUBLICIDAD",
    limpieza: "LIMPIEZA",
    impuestos: "IMPUESTOS Y PERMISOS",
    otros: "OTROS"
};

export const EXPENSE_METHODS = ["efectivo", "transferencia", "tarjeta"];

export const categoryLabel = (category) => EXPENSE_CATEGORIES[category] || EXPENSE_CATEGORIES.otros;

const cents = (value) => Math.round(value * 100) / 100;
const sum = (list) => cents(list.reduce((total, x) => total + (Number(x.amount) || 0), 0));

export const countsAsExpense = (expense) => expense?.voided !== true;

/* La plata salió de la caja del local (y no del bolsillo de alguien). */
export const paidFromCash = (expense) => countsAsExpense(expense) && expense.paymentMethod === "efectivo" && expense.fromCash === true;

export const expensesTotal = (expenses) => sum(expenses.filter(countsAsExpense));

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00Z`))
    && new Date(`${value}T00:00Z`).toISOString().slice(0, 10) === value;

/* Lo escrito en NUEVO GASTO -> { doc } para guardar o { error }. */
export function buildExpense(form, todayStr) {
    const description = String(form.description || "").trim().slice(0, 100);
    const amount = cents(Number(form.amount));
    if (!description) return { error: "Poné en qué se gastó." };
    if (!(amount > 0) || amount > 10_000_000) return { error: "Revisá el monto." };
    if (!isDate(form.date)) return { error: "Revisá la fecha." };
    if (form.date > todayStr) return { error: "La fecha todavía no llega. Registralo cuando lo pagués." };
    if (!Object.hasOwn(EXPENSE_CATEGORIES, form.category)) return { error: "Elegí una categoría." };
    if (!EXPENSE_METHODS.includes(form.paymentMethod)) return { error: "Elegí cómo se pagó." };
    return {
        doc: {
            date: form.date,
            description,
            category: form.category,
            amount,
            paymentMethod: form.paymentMethod,
            fromCash: form.paymentMethod === "efectivo" && form.fromCash === true,
            supplier: String(form.supplier || "").trim().slice(0, 80),
            note: String(form.note || "").trim().slice(0, 200),
            fixedId: form.fixedId || null
        }
    };
}

export function buildFixedExpense(form) {
    const name = String(form.name || "").trim().slice(0, 100);
    const amount = cents(Number(form.amount));
    const day = Number(form.day);
    if (!name) return { error: "Ponele un nombre." };
    if (!(amount > 0) || amount > 10_000_000) return { error: "Revisá el monto." };
    if (!Number.isInteger(day) || day < 1 || day > 31) return { error: "El día va de 1 a 31." };
    if (!Object.hasOwn(EXPENSE_CATEGORIES, form.category)) return { error: "Elegí una categoría." };
    if (!EXPENSE_METHODS.includes(form.paymentMethod)) return { error: "Elegí cómo se paga." };
    return { doc: { name, amount, day, category: form.category, paymentMethod: form.paymentMethod } };
}

/* ---------- meses ("2026-12") ---------- */

export const monthOf = (date) => String(date).slice(0, 7);

export function shiftMonth(month, by) {
    const [y, m] = month.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

export const daysInMonth = (month) => {
    const [y, m] = month.split("-").map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

const MONTHS = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"];
export const monthLabel = (month) => `${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;

export const expensesOfMonth = (expenses, month) =>
    expenses
        .filter((x) => monthOf(x.date) === month)
        .sort((a, b) => String(b.date).localeCompare(String(a.date)) || (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

/* Total por categoría, de mayor a menor. `share` en % del total. */
export function expensesByCategory(expenses) {
    const counted = expenses.filter(countsAsExpense);
    const total = sum(counted);
    return Object.keys(EXPENSE_CATEGORIES)
        .map((category) => {
            const list = counted.filter((x) => (Object.hasOwn(EXPENSE_CATEGORIES, x.category) ? x.category : "otros") === category);
            return { category, label: categoryLabel(category), total: sum(list), count: list.length };
        })
        .filter((x) => x.count)
        .map((x) => ({ ...x, share: total ? Math.round((x.total / total) * 100) : 0 }))
        .sort((a, b) => b.total - a.total);
}

/* Ingresos menos gastos. margin en %, o null si no entró nada. */
export function profitOf(income, spent) {
    const profit = cents(income - spent);
    return { profit, margin: income > 0 ? Math.round((profit / income) * 100) : null };
}

/*
 * Los gastos fijos de un mes: pagado, vencido, hoy o por venir. El día 31
 * en un mes de 30 vence el 30. Los creados después de ese mes no salen.
 */
export function fixedForMonth(fixed, expenses, month, todayStr) {
    return fixed
        .map((item) => {
            const due = `${month}-${String(Math.min(item.day, daysInMonth(month))).padStart(2, "0")}`;
            const paid = expenses.filter((x) => countsAsExpense(x) && x.fixedId === item.id && monthOf(x.date) === month);
            const state = paid.length ? "paid" : due < todayStr ? "late" : due === todayStr ? "today" : "next";
            return { ...item, due, state, paidAmount: sum(paid) };
        })
        .filter((item) => {
            const created = item.createdAt?.toDate?.();
            return item.state === "paid" || !created || monthOf(todayIn(created)) <= month;
        })
        .sort((a, b) => a.due.localeCompare(b.due) || String(a.name).localeCompare(String(b.name)));
}

/* Lo que falta pagar este mes. */
export const fixedPending = (items) => sum(items.filter((x) => x.state !== "paid"));

/*
 * Ingresos y gastos de cada día del mes y lo que van sumando, para el
 * gráfico de RESUMEN.
 * incomeRows: [{ day: "2026-12-07", total }].
 */
export function dailyMoney(incomeRows, expenses, month) {
    const days = Array.from({ length: daysInMonth(month) }, (_, i) => ({ date: `${month}-${String(i + 1).padStart(2, "0")}`, income: 0, spent: 0 }));
    const at = (date) => (monthOf(date) === month ? days[Number(date.slice(8)) - 1] : null);
    for (const row of incomeRows) {
        const day = at(row.day);
        if (day) day.income = cents(day.income + (Number(row.total) || 0));
    }
    for (const x of expenses.filter(countsAsExpense)) {
        const day = at(x.date);
        if (day) day.spent = cents(day.spent + (Number(x.amount) || 0));
    }
    let incomeSum = 0;
    let spentSum = 0;
    return days.map((day) => {
        incomeSum = cents(incomeSum + day.income);
        spentSum = cents(spentSum + day.spent);
        return { ...day, incomeSum, spentSum };
    });
}

/* CSV para Excel (con BOM). Los anulados no van. */
export function expensesCsv(expenses) {
    const lines = [["FECHA", "CONCEPTO", "CATEGORIA", "PROVEEDOR", "METODO", "DE LA CAJA", "POR", "NOTA", "MONTO"]];
    for (const x of expenses.filter(countsAsExpense)) {
        lines.push([
            fdate(x.date), x.description, categoryLabel(x.category), x.supplier || "", paymentLabel(x.paymentMethod),
            paidFromCash(x) ? "SI" : "", x.createdByEmail || "", x.note || "", Number(x.amount || 0).toFixed(2)
        ]);
    }
    return "\ufeff" + lines.map((line) => line.map(csvCell).join(",")).join("\r\n");
}
