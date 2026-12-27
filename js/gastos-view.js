/*
 * GASTOS: lo que se gastó cada mes, por categoría, los gastos fijos que
 * faltan pagar y la ganancia (ingresos de VENTAS menos gastos). Los cálculos
 * están en js/expense-logic.js.
 *
 * El mes actual llega en vivo (admin.js). Un mes anterior se lee una sola
 * vez, al abrirlo, para no volver a leer el año entero.
 */

import { addDays } from './calendar-logic.js';
import {
    EXPENSE_CATEGORIES,
    EXPENSE_METHODS,
    buildExpense,
    buildFixedExpense,
    categoryLabel,
    countsAsExpense,
    daysInMonth,
    expensesByCategory,
    expensesCsv,
    expensesOfMonth,
    expensesTotal,
    fixedForMonth,
    fixedPending,
    monthLabel,
    monthOf,
    paidFromCash,
    profitOf,
    shiftMonth
} from './expense-logic.js';
import { fdate, money, plural, todayIn } from './format.js';
import { esc } from './html-safety.js';
import { filterItems, parseMove } from './inventory-logic.js';
import { addWithStock, voidWithStock } from './inventory-writes.js';
import { $, $$, closeModal, downloadCsv, fs, localMidnight, logAction, mergeById, modal, state, today } from './panel.js';
import { buildSalesRows, countsAsSale, paymentLabel } from './sales-logic.js';
import { confirmDialog, toast, toastError, withBusy } from './ui.js';

let month = '';
let category = '';
const pastMonths = new Map(); // mes -> { reservations, sales, expenses } | 'loading' | 'error'

export function forgetExpenses() {
    pastMonths.clear();
    month = '';
    category = '';
}

const shownMonth = () => month || monthOf(today());
const isLive = (m) => `${m}-01` >= (state.liveStart || today());

/* Lo que entró ese mes, con las mismas filas que VENTAS. */
export function incomeRowsOf(m, extra = {}) {
    return buildSalesRows({
        reservations: mergeById(extra.reservations || [], state.reservations),
        sales: mergeById(extra.sales || [], state.sales)
    })
        .filter((row) => countsAsSale(row) && row.date)
        .map((row) => ({ day: todayIn(row.date), total: row.total }))
        .filter((row) => monthOf(row.day) === m);
}

const totalOf = (rows) => Math.round(rows.reduce((sum, row) => sum + row.total, 0) * 100) / 100;

async function loadMonth(m) {
    if (isLive(m) || pastMonths.has(m)) return;
    pastMonths.set(m, 'loading');
    const from = `${m}-01`;
    const until = `${shiftMonth(m, 1)}-01`;
    const between = (name, field, a, b) =>
        fs.getDocs(fs.query(fs.collection(fs.db, name), fs.where(field, '>=', a), fs.where(field, '<', b)));
    try {
        const [reservations, sales, expenses] = await Promise.all([
            // VENTAS cuenta una reserva el día que se aprobó, que suele ser antes de la fecha.
            between('reservations', 'date', addDays(from, -7), addDays(until, 31)),
            between('sales', 'createdAt', localMidnight(from), localMidnight(until)),
            between('expenses', 'date', from, until)
        ]);
        const list = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (!state.currentUser) return;
        pastMonths.set(m, { reservations: list(reservations), sales: list(sales), expenses: list(expenses) });
    } catch (error) {
        pastMonths.set(m, 'error');
        toastError(error, 'No se pudo cargar ese mes.');
    }
    renderExpenses();
}

const loadedMonth = (m) => (typeof pastMonths.get(m) === 'object' ? pastMonths.get(m) : {});
const allExpenses = (m) => mergeById(loadedMonth(m).expenses || [], state.expenses);

/* La cuenta del mes. También la usa RESUMEN. */
export const metric = (label, value, note = '', tone = '') =>
    `<div class="metric"><span>${label}</span><strong class="${tone}">${value}</strong>${note ? `<small>${note}</small>` : ''}</div>`;

export function balanceHtml(income, spent) {
    const { profit } = profitOf(income, spent);
    return metric('ENTRÓ', money(income)) + metric('SALIÓ', money(spent)) + (profit < 0 ? metric('FALTAN', money(-profit), '', 'is-loss') : metric('QUEDA', money(profit), '', 'is-gain'));
}

const DUE = { paid: 'PAGADO', late: 'VENCIDO', today: 'VENCE HOY', next: '' };

function fixedHtml(items) {
    if (!items.length) {
        return `<p class="settings-description">Alquiler, luz, sueldos: agregalos una vez y cada mes ves cuáles faltan.</p>
            <button type="button" class="ghost" data-fixed-manage>AGREGAR GASTO FIJO</button>`;
    }
    return items
        .map((item) => `<div class="due-row" data-state="${item.state}">
            <span><strong>${esc(item.name)}</strong><small>${DUE[item.state] || `EL ${Number(item.due.slice(8))}`}</small></span>
            <b>${money(item.state === 'paid' ? item.paidAmount : item.amount)}</b>
            ${item.state === 'paid' ? '' : `<button type="button" class="mini" data-pay-fixed="${esc(item.id)}">PAGAR</button>`}
        </div>`)
        .join('');
}

function rowHtml(x) {
    const voided = x.voided === true;
    const small = esc(x.supplier || '');
    const note = voided
        ? `<br><small class="void-note">ANULADO${x.voidReason ? `: ${esc(x.voidReason)}` : ''}${x.voidedByEmail ? ` · ${esc(x.voidedByEmail)}` : ''}</small>`
        : x.note ? `<br><small>${esc(x.note)}</small>` : '';
    return `<tr class="${voided ? 'voided' : ''}">
        <td>${esc(fdate(x.date))}</td>
        <td><span>${esc(x.description)}${small ? `<br><small>${small}</small>` : ''}${note}</span></td>
        <td>${esc(categoryLabel(x.category))}</td>
        <td>${esc(paymentLabel(x.paymentMethod))}${paidFromCash(x) ? ' DE LA CAJA' : ''}</td>
        <td class="num">${money(x.amount)}</td>
        <td class="row-actions">${voided ? '' : `<button type="button" class="mini ghost" data-void-expense="${esc(x.id)}">ANULAR</button>`}</td>
    </tr>`;
}

export function renderExpenses() {
    if (!state.currentUser) return;
    const m = shownMonth();
    const status = pastMonths.get(m);
    const waiting = status === 'loading' || (isLive(m) && !state.expensesLoaded && !state.expensesError);
    const expenses = expensesOfMonth(allExpenses(m), m);
    const categories = expensesByCategory(expenses);
    if (category && !categories.some((c) => c.category === category)) category = '';
    const shown = category ? expenses.filter((x) => x.category === category) : expenses;

    $('#expenseMonth').textContent = monthLabel(m);
    $('#expenseNext').disabled = m >= monthOf(today());

    const failed = status === 'error' || (isLive(m) && state.expensesError);
    if (waiting || failed) {
        const text = waiting
            ? 'Cargando…'
            : state.expensesError === 'permission-denied'
                ? 'Falta publicar las reglas de la base de datos para usar GASTOS.'
                : 'No se pudieron cargar los gastos. Recargá la página.';
        $('#expenseMetrics').innerHTML = '';
        $('#fixedList').innerHTML = $('#expenseCategories').innerHTML = `<p class="settings-description">${text}</p>`;
        $('#expensesTable').innerHTML = `<tr><td colspan="6">${text}</td></tr>`;
        $('#exportExpensesBtn').disabled = true;
        return;
    }

    const spent = expensesTotal(expenses);
    const income = totalOf(incomeRowsOf(m, loadedMonth(m)));
    const fixed = fixedForMonth(state.fixedExpenses, expenses, m, today());

    const pending = fixedPending(fixed);
    $('#expenseMetrics').innerHTML = balanceHtml(income, spent) + metric('FIJOS SIN PAGAR', money(pending));
    $('#fixedList').innerHTML = fixedHtml(fixed);
    $('#expenseCategories').innerHTML = categories.length
        ? categories
              .map((c) => `<button type="button" class="category-row${c.category === category ? ' active' : ''}" data-category="${esc(c.category)}" aria-pressed="${c.category === category}">
                    <span>${esc(c.label)}</span><b>${money(c.total)}</b><small>${c.share}%</small>
                    <i class="bar"><i style="width:${c.share}%"></i></i>
                </button>`)
              .join('')
        : '<p class="settings-description">Todavía no hay gastos este mes.</p>';
    $('#expensesTable').innerHTML = shown.length ? shown.map(rowHtml).join('') : '<tr><td colspan="6">No hay gastos este mes.</td></tr>';
    $('#expenseFilter').hidden = !category;
    $('#expenseFilter').textContent = category ? `SOLO ${categoryLabel(category)}: VER TODOS` : '';
    $('#exportExpensesBtn').disabled = !expenses.some(countsAsExpense);
}

export function openMonth() {
    renderExpenses();
    loadMonth(shownMonth());
}

function moveMonth(by) {
    const next = shiftMonth(shownMonth(), by);
    if (next > monthOf(today())) return;
    if (pastMonths.get(next) === 'error') pastMonths.delete(next);
    month = next;
    category = '';
    loadMonth(next);
    renderExpenses();
}

/* ---------- nuevo gasto ---------- */

const options = (entries, selected) =>
    entries.map(([value, label]) => `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');
const categoryOptions = (selected) => options(Object.entries(EXPENSE_CATEGORIES), selected);
const methodOptions = (selected) => options(EXPENSE_METHODS.map((x) => [x, paymentLabel(x)]), selected);

export function openNewExpense(preset = {}) {
    const start = { date: today(), description: '', category: 'producto', amount: '', paymentMethod: 'efectivo', ...preset };
    modal(`
        <span class="eyebrow">GASTOS</span>
        <h2>${start.fixedId ? 'PAGAR GASTO FIJO' : 'NUEVO GASTO'}</h2>
        <form id="expenseForm">
            <label>EN QUÉ SE GASTÓ<input name="description" maxlength="100" required autocomplete="off" value="${esc(start.description)}"></label>
            <div class="form-row">
                <label>MONTO (L)<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required value="${esc(start.amount)}"></label>
                <label>FECHA DE PAGO<input name="date" type="date" max="${esc(today())}" required value="${esc(start.date)}"></label>
            </div>
            <div class="form-row">
                <label>CATEGORÍA<select name="category">${categoryOptions(start.category)}</select></label>
                <label>CÓMO SE PAGÓ<select name="paymentMethod">${methodOptions(start.paymentMethod)}</select></label>
            </div>
            <label class="check" id="fromCashRow"><input name="fromCash" type="checkbox" checked>SALIÓ DE LA CAJA DEL LOCAL (SE RESTA EN EL CIERRE)</label>
            ${start.fixedId || !state.inventory.length ? '' : `<div class="form-row">
                <label>SUMAR AL INVENTARIO<select name="stockItem"><option value="">NO</option>${options(filterItems(state.inventory).map((x) => [x.id, x.name]), '')}</select></label>
                <label id="stockRow" hidden>CUÁNTOS<input name="stockAmount" type="number" inputmode="numeric" min="1" step="1"></label>
            </div>`}
            <label>PROVEEDOR (OPCIONAL)<input name="supplier" maxlength="80" autocomplete="off"></label>
            <label>NOTA (OPCIONAL)<input name="note" maxlength="200" autocomplete="off"></label>
            <button class="primary" type="submit">REGISTRAR GASTO</button>
        </form>`);
    const form = $('#expenseForm');
    const showCash = () => { $('#fromCashRow').hidden = form.elements.paymentMethod.value !== 'efectivo'; };
    form.elements.paymentMethod.onchange = showCash;
    showCash();
    const stockItem = form.elements.stockItem;
    if (stockItem) stockItem.onchange = () => { $('#stockRow').hidden = !stockItem.value; };
    form.elements[start.description ? 'amount' : 'description'].focus();
    form.onsubmit = async (event) => {
        event.preventDefault();
        const f = form.elements;
        const { doc, error } = buildExpense(
            {
                ...Object.fromEntries(['description', 'amount', 'date', 'category', 'paymentMethod', 'supplier', 'note'].map((key) => [key, f[key].value])),
                fromCash: f.fromCash.checked,
                fixedId: start.fixedId
            },
            today()
        );
        if (error) return toast(error, 'error');
        const itemId = f.stockItem?.value || null;
        const move = itemId ? parseMove({ kind: 'in', amount: f.stockAmount.value, reason: 'compra' }, 0) : {};
        if (move.error) return toast('Poné cuántos entraron al inventario.', 'error');
        const ok = await withBusy(
            form.querySelector('button[type="submit"]'),
            'REGISTRANDO...',
            () =>
                addWithStock('expenses', {
                    ...doc,
                    createdBy: state.currentUser.uid,
                    createdByEmail: state.currentUser.email || null,
                    createdAt: fs.serverTimestamp()
                }, itemId, { ...move, note: doc.supplier }),
            { success: `Gasto registrado: ${money(doc.amount)}.`, error: 'No se pudo registrar el gasto.' }
        );
        if (!ok) return;
        logAction('expenseCreate', { type: 'expense', label: doc.description }, `${money(doc.amount)} · ${categoryLabel(doc.category)} · ${paymentLabel(doc.paymentMethod)}`);
        closeModal();
        const m = monthOf(doc.date);
        if (!isLive(m)) {
            pastMonths.delete(m);
            loadMonth(m);
        }
    };
}

function payFixed(id) {
    const item = state.fixedExpenses.find((x) => x.id === id);
    if (!item) return;
    const m = shownMonth();
    openNewExpense({
        description: item.name,
        amount: item.amount,
        category: item.category,
        paymentMethod: item.paymentMethod,
        fixedId: id,
        // En un mes que ya pasó, el pago tiene que quedar en ese mes.
        date: m === monthOf(today()) ? today() : `${m}-${String(Math.min(item.day, daysInMonth(m))).padStart(2, '0')}`
    });
}

async function voidExpense(id, button) {
    const m = shownMonth();
    const expense = allExpenses(m).find((x) => x.id === id);
    if (!expense) return;
    const answer = await confirmDialog({
        title: '¿ANULAR ESTE GASTO?',
        message: `${expense.description} · ${money(expense.amount)}. Queda en la lista tachado, pero deja de sumar. No se puede deshacer: si te equivocaste, registralo de nuevo.`,
        confirmLabel: 'ANULAR GASTO',
        danger: true,
        reason: true,
        reasonLabel: 'MOTIVO (QUEDA EN EL GASTO)'
    });
    if (!answer) return;
    const voidReason = String(answer.reason || '').trim().slice(0, 200) || null;
    const ok = await withBusy(
        button,
        '...',
        () =>
            voidWithStock('expenses', expense, {
                voided: true,
                voidedAt: fs.serverTimestamp(),
                voidedBy: state.currentUser.uid,
                voidedByEmail: state.currentUser.email || null,
                voidReason
            }, expense.description),
        { success: 'Gasto anulado.', error: 'No se pudo anular el gasto.' }
    );
    if (!ok) return;
    const old = loadedMonth(m).expenses?.find((x) => x.id === id);
    if (old) Object.assign(old, { voided: true, voidReason, voidedByEmail: state.currentUser.email || null });
    renderExpenses();
    logAction('expenseVoid', { type: 'expense', id, label: expense.description }, [money(expense.amount), voidReason].filter(Boolean).join(' · '));
}

/* ---------- gastos fijos ---------- */

let fixedOpen = false;

export function onFixedChanged() {
    renderExpenses();
    // Con algo a medio escribir no se vuelve a dibujar.
    if (fixedOpen && !$('#modalContent').contains(document.activeElement?.closest('form'))) renderFixedModal();
}

const fixedFields = (x = {}) => `
    <label>NOMBRE<input name="name" maxlength="100" required autocomplete="off" value="${esc(x.name || '')}"></label>
    <div class="form-row">
        <label>MONTO (L)<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" required value="${esc(x.amount ?? '')}"></label>
        <label>DÍA DEL MES<input name="day" type="number" inputmode="numeric" min="1" max="31" required value="${esc(x.day ?? '')}"></label>
    </div>
    <div class="form-row">
        <label>CATEGORÍA<select name="category">${categoryOptions(x.category || 'servicios')}</select></label>
        <label>CÓMO SE PAGA<select name="paymentMethod">${methodOptions(x.paymentMethod || 'transferencia')}</select></label>
    </div>`;

function renderFixedModal() {
    const list = [...state.fixedExpenses].sort((a, b) => a.day - b.day);
    modal(
        `<span class="eyebrow">CADA MES</span>
        <h2>GASTOS FIJOS</h2>
        <p class="settings-description">Solo son recordatorios. El pago se registra con PAGAR.</p>
        ${list
            .map((x) => `<details class="fixed-item"><summary><span>${esc(x.name)}<small>DÍA ${esc(x.day)} DE CADA MES</small></span><b>${money(x.amount)}</b></summary>
                <form data-fixed="${esc(x.id)}">${fixedFields(x)}
                <div class="product-actions"><button type="submit" class="mini">GUARDAR</button><button type="button" class="danger mini" data-delete-fixed>ELIMINAR</button></div></form></details>`)
            .join('')}
        <h3>AGREGAR</h3>
        <form id="fixedForm">${fixedFields()}<button class="primary" type="submit">AGREGAR GASTO FIJO</button></form>`,
        { onClose: () => { fixedOpen = false; } }
    );
    fixedOpen = true;
    $$('#modalContent form').forEach((form) => {
        const id = form.dataset.fixed;
        form.onsubmit = (event) => {
            event.preventDefault();
            saveFixed(form, id);
        };
        const remove = form.querySelector('[data-delete-fixed]');
        if (remove) remove.onclick = () => deleteFixed(id, remove);
    });
}

async function saveFixed(form, id) {
    const { doc, error } = buildFixedExpense(Object.fromEntries(new FormData(form)));
    if (error) return toast(error, 'error');
    const ok = await withBusy(
        form.querySelector('button[type="submit"]'),
        '...',
        () =>
            id
                ? fs.updateDoc(fs.doc(fs.db, 'fixedExpenses', id), { ...doc, updatedAt: fs.serverTimestamp() })
                : fs.addDoc(fs.collection(fs.db, 'fixedExpenses'), { ...doc, createdBy: state.currentUser.uid, createdAt: fs.serverTimestamp() }),
        { success: id ? 'Gasto fijo actualizado.' : `${doc.name} agregado.`, error: 'No se pudo guardar el gasto fijo.' }
    );
    if (!ok) return;
    logAction(id ? 'fixedUpdate' : 'fixedCreate', { type: 'fixedExpense', id, label: doc.name }, `${money(doc.amount)} · día ${doc.day}`);
    document.activeElement?.blur();
    if (fixedOpen) setTimeout(() => fixedOpen && renderFixedModal(), 80);
}

async function deleteFixed(id, button) {
    const item = state.fixedExpenses.find((x) => x.id === id);
    const answer = await confirmDialog({
        title: '¿ELIMINAR GASTO FIJO?',
        message: `${item?.name || ''}. Deja de aparecer cada mes. Los pagos que ya registraste no cambian.`,
        confirmLabel: 'ELIMINAR',
        danger: true
    });
    if (!answer) return;
    const ok = await withBusy(button, '...', () => fs.deleteDoc(fs.doc(fs.db, 'fixedExpenses', id)), {
        success: 'Gasto fijo eliminado.',
        error: 'No se pudo eliminar.'
    });
    if (!ok) return;
    logAction('fixedDelete', { type: 'fixedExpense', id, label: item?.name });
    setTimeout(() => fixedOpen && renderFixedModal(), 80);
}

/* ---------- arranque ---------- */

export function setupExpenses() {
    $('#newExpenseBtn').onclick = () => openNewExpense();
    $('#fixedExpensesBtn').onclick = renderFixedModal;
    $('#exportExpensesBtn').onclick = () => {
        const m = shownMonth();
        const list = expensesOfMonth(allExpenses(m), m).filter(countsAsExpense);
        downloadCsv(expensesCsv(list), `gastos_inercia_${m}.csv`);
        toast(`${plural(list.length, 'gasto exportado', 'gastos exportados')}.`);
    };
    $('#expensePrev').onclick = () => moveMonth(-1);
    $('#expenseNext').onclick = () => moveMonth(1);
    $('#expenseFilter').onclick = () => {
        category = '';
        renderExpenses();
    };
    $('#view-gastos').addEventListener('click', (event) => {
        const at = (selector) => event.target.closest(selector);
        if (at('[data-pay-fixed]')) payFixed(at('[data-pay-fixed]').dataset.payFixed);
        else if (at('[data-fixed-manage]')) renderFixedModal();
        else if (at('[data-void-expense]')) voidExpense(at('[data-void-expense]').dataset.voidExpense, at('[data-void-expense]'));
        else if (at('[data-category]')) {
            const next = at('[data-category]').dataset.category;
            category = category === next ? '' : next;
            renderExpenses();
        }
    });
}
