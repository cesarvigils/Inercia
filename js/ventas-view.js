/*
 * VENTAS: reservas aprobadas + ventas manuales del período, por método de
 * pago, la ocupación por día y hora, NUEVA VENTA y el catálogo de
 * PRODUCTOS.
 *
 * Una venta manual mal cargada no se borra: se ANULA (queda tachada, con
 * quién, cuándo y por qué) y deja de sumar en los totales y en el CSV.
 *
 * Los filtros de esta vista se buscan por [data-range]: el selector
 * `.filter` también agarraba los botones de REEMBOLSOS.
 */

import { logEntry, occupancyHeatmap } from './admin-insights.js';
import { addDays } from './calendar-logic.js';
import { cashClosing, cashDifference } from './cash-logic.js';
import { fdate, ftime, money, plural, toDate } from './format.js';
import { esc } from './html-safety.js';
import { addWithStock, itemOfProduct, voidWithStock } from './inventory-writes.js';
import { $, $$, activeRigs, closeModal, downloadCsv, fs, hooks, logAction, mergeById, modal, state, today } from './panel.js';
import { DAY_SHORT } from './promo-logic.js';
import {
    PAYMENT_LABELS,
    buildSalesRows,
    countsAsSale,
    isInSalesRange,
    matchesPaymentFilter,
    paymentBreakdown,
    paymentLabel,
    saleDescription,
    salesCsv
} from './sales-logic.js';
import { confirmDialog, toast, toastError, withBusy } from './ui.js';

let range = 'month';
let customRange = { from: '', to: '' };
let methodFilter = '';
let archive = { reservations: [], sales: [] };
let archiveRequest = 0;
let lastRows = [];

let heatReservations = null;
let heatLoading = false;
let heatWeeks = 8;
const HEAT_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

let productsModalOpen = false;

export const salesRange = () => range;

export function forgetSalesData() {
    heatReservations = null;
    archive = { reservations: [], sales: [] };
}

export function setupSales() {
    $$('[data-range]').forEach(
        (b) =>
            (b.onclick = () => {
                $$('[data-range]').forEach((x) => x.classList.toggle('active', x === b));
                range = b.dataset.range;
                $('#customRange').hidden = range !== 'custom';
                if (range === 'custom') {
                    if (!$('#salesFrom').value) $('#salesFrom').value = `${today().slice(0, 8)}01`;
                    if (!$('#salesTo').value) $('#salesTo').value = today();
                    applyCustomRange();
                } else {
                    hooks.ensureYearArchive({ ifNeeded: true });
                    renderSales();
                }
            })
    );
    $('#salesFrom').onchange = applyCustomRange;
    $('#salesTo').onchange = applyCustomRange;
    $('#salesMethod').innerHTML = `<option value="">TODOS LOS MÉTODOS</option>${Object.entries(PAYMENT_LABELS)
        .map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`)
        .join('')}`;
    $('#salesMethod').onchange = (e) => {
        methodFilter = e.target.value;
        renderSales();
    };
    $('#exportSalesBtn').onclick = exportSales;
    $('#newSaleBtn').onclick = openNewSale;
    $('#cashCloseBtn').onclick = () => openCashClosing();
    $('#manageProductsBtn').onclick = renderProductsModal;
    $('#salesTable').addEventListener('click', (event) => {
        if (event.target.closest('[data-all-sales]')) {
            showAll = true;
            renderSales();
            return;
        }
        const button = event.target.closest('[data-void]');
        if (button) voidSale(button.dataset.void, button);
    });
    $$('[data-heat-weeks]').forEach(
        (b) =>
            (b.onclick = () => {
                heatWeeks = Number(b.dataset.heatWeeks);
                $$('[data-heat-weeks]').forEach((x) => x.classList.toggle('active', x === b));
                renderHeatmap();
            })
    );
}

/*
 * Rango PERSONALIZADO. Si empieza antes de liveStart (lo que traen los
 * listeners), esos meses se leen aparte, una sola vez por cambio.
 */
async function applyCustomRange() {
    customRange = { from: $('#salesFrom').value, to: $('#salesTo').value };
    if (customRange.from && customRange.to && customRange.to < customRange.from) {
        toast('La fecha final es anterior a la inicial.', 'error');
        return;
    }
    const boundary = state.liveStart || `${today().slice(0, 4)}-01-01`;
    const request = ++archiveRequest;
    archive = { reservations: [], sales: [] };
    if (customRange.from && customRange.from < boundary) {
        $('#salesTable').innerHTML = '<tr><td colspan="7">Cargando ventas anteriores...</td></tr>';
        try {
            const until = customRange.to && customRange.to < boundary ? customRange.to : addDays(boundary, -1);
            const [y, m, d] = until.split('-').map(Number);
            const [rs, ss] = await Promise.all([
                fs.getDocs(
                    fs.query(fs.collection(fs.db, 'reservations'), fs.where('date', '>=', customRange.from), fs.where('date', '<=', until))
                ),
                fs.getDocs(
                    fs.query(
                        fs.collection(fs.db, 'sales'),
                        fs.where('createdAt', '>=', fs.timestampFromDate(new Date(`${customRange.from}T00:00`))),
                        fs.where('createdAt', '<', fs.timestampFromDate(new Date(y, m - 1, d + 1)))
                    )
                )
            ]);
            if (request !== archiveRequest) return;
            archive = {
                reservations: rs.docs.map((x) => ({ id: x.id, ...x.data() })),
                sales: ss.docs.map((x) => ({ id: x.id, ...x.data() }))
            };
        } catch (error) {
            toastError(error, 'No se pudieron cargar las ventas anteriores.');
        }
    }
    if (request === archiveRequest) renderSales();
}

function salesRows() {
    const byId = (list) => [...new Map(list.map((x) => [x.id, x])).values()];
    const custom = range === 'custom';
    const user = state.currentUser;
    return buildSalesRows({
        reservations: custom ? byId([...archive.reservations, ...state.reservations]) : state.reservations,
        sales: custom ? byId([...archive.sales, ...state.sales]) : state.sales,
        adminEmails: user ? { [user.uid]: user.email || '' } : {}
    })
        .filter((x) => isInSalesRange(x.date, range, new Date(), customRange))
        .filter((x) => matchesPaymentFilter(x, methodFilter))
        .sort((x, y) => y.date - x.date);
}

const timeOf = (date) => ftime(`${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`);

function saleRowHtml(s) {
    const voided = s.voided === true;
    const action =
        s.type !== 'reservation' && !voided
            ? `<button type="button" class="mini ghost" data-void="${esc(s.id)}" title="Anular esta venta (queda en la lista, pero no suma)">ANULAR</button>`
            : '';
    const voidNote = voided
        ? `<br><small class="void-note">ANULADA${s.voidReason ? `: ${esc(s.voidReason)}` : ''}${s.voidedByEmail ? ` · ${esc(s.voidedByEmail)}` : ''}</small>`
        : '';
    return `<tr class="${voided ? 'voided' : ''}">
        <td>${s.date ? `${esc(s.date.toLocaleDateString('es-HN'))}<br><small>${esc(timeOf(s.date))}</small>` : 'N/D'}</td>
        <td>${esc(saleDescription(s))}${voidNote}</td>
        <td>${esc(paymentLabel(s.paymentMethod))}</td>
        <td>${s.type === 'reservation' ? 'RESERVA' : 'MANUAL'}</td>
        <td class="by-cell">${esc(s.by || '—')}</td>
        <td class="num">${money(s.total)}</td>
        <td class="row-actions">${action}</td>
    </tr>`;
}

// Un mes son cientos de filas: primero las últimas, y el resto si se pide.
const FIRST_ROWS = 40;
let showAll = false;
const moreRowHtml = (count) =>
    showAll || count <= FIRST_ROWS ? '' : `<tr class="more-row"><td colspan="7"><button type="button" class="ghost" data-all-sales>VER LAS ${count} VENTAS</button></td></tr>`;

export function renderSales() {
    const rows = salesRows();
    const counted = rows.filter(countsAsSale);
    lastRows = rows;
    const total = counted.reduce((sum, x) => sum + x.total, 0);
    const voided = rows.length - counted.length;
    $('#salesMetrics').innerHTML = [
        ['VENTAS TOTALES', money(total), methodFilter ? paymentLabel(methodFilter) : ''],
        ['TRANSACCIONES', counted.length, voided ? plural(voided, 'ANULADA', 'ANULADAS') : ''],
        ['PROMEDIO', money(counted.length ? total / counted.length : 0), ''],
        ['RESERVAS', counted.filter((x) => x.type === 'reservation').length, '']
    ]
        .map((x) => `<div class="metric"><span>${x[0]}</span><strong>${x[1]}</strong>${x[2] ? `<small>${esc(x[2])}</small>` : ''}</div>`)
        .join('');

    $('#paymentBreakdown').innerHTML = paymentBreakdown(counted)
        .map((p) => {
            const share = total ? Math.round((p.total / total) * 100) : 0;
            return `<div class="breakdown-item">
                <span>${esc(p.label)}</span>
                <strong>${money(p.total)}</strong>
                <small>${plural(p.count, 'TRANSACCIÓN', 'TRANSACCIONES')} · ${share}%</small>
                <div class="bar"><i style="width:${share}%"></i></div>
            </div>`;
        })
        .join('');

    $('#salesTable').innerHTML = rows.length
        ? rows.slice(0, showAll ? rows.length : FIRST_ROWS).map(saleRowHtml).join('') + moreRowHtml(rows.length)
        : '<tr><td colspan="7">No hay ventas en este período.</td></tr>';
    $('#exportSalesBtn').disabled = !counted.length;
}

function exportSales() {
    const counted = lastRows.filter(countsAsSale);
    if (!counted.length) return;
    const label = range === 'custom' ? `${customRange.from || 'inicio'}_a_${customRange.to || 'hoy'}` : `${range}_${today()}`;
    downloadCsv(salesCsv(lastRows), `ventas_inercia_${label}${methodFilter ? `_${methodFilter}` : ''}.csv`);
    toast(`${plural(counted.length, 'venta exportada', 'ventas exportadas')}.`);
}

async function voidSale(id, button) {
    const sale = state.sales.find((s) => s.id === id) || archive.sales.find((s) => s.id === id);
    if (!sale) return;
    const answer = await confirmDialog({
        title: '¿ANULAR ESTA VENTA?',
        message: `${saleDescription(sale)} · ${money(sale.total)} · ${paymentLabel(sale.paymentMethod)}.\nQueda en la lista tachada, pero deja de sumar en los totales y en el CSV. No se puede deshacer: si te equivocaste, registrala de nuevo.`,
        confirmLabel: 'ANULAR VENTA',
        danger: true,
        reason: true,
        reasonLabel: 'MOTIVO (QUEDA EN LA VENTA)'
    });
    if (!answer) return;
    const ok = await withBusy(
        button,
        '...',
        () =>
            voidWithStock('sales', sale, {
                voided: true,
                voidedAt: fs.serverTimestamp(),
                voidedBy: state.currentUser.uid,
                voidedByEmail: state.currentUser.email || null,
                voidReason: String(answer.reason || '').trim().slice(0, 200) || null
            }, saleDescription(sale)),
        { success: 'Venta anulada.', error: 'No se pudo anular la venta.' }
    );
    if (!ok) return;
    // El rango PERSONALIZADO lee ventas viejas aparte: reflejar el cambio ahí también.
    const old = archive.sales.find((s) => s.id === id);
    if (old) Object.assign(old, { voided: true, voidReason: answer.reason || null, voidedByEmail: state.currentUser.email || null });
    renderSales();
    logAction('saleVoid', { type: 'sale', id, label: saleDescription(sale) }, `${money(sale.total)}${answer.reason ? ` · ${answer.reason}` : ''}`);
}

/* ---------------- cierre de caja ---------------- */

/*
 * CIERRE DE CAJA: el efectivo que tendría que haber hoy (reservas marcadas
 * PAGADA hoy + ventas manuales) contra lo contado. Se guarda en adminLog
 * (ACTIVIDAD), que nadie puede editar ni borrar. Se puede cerrar de nuevo:
 * quedan los dos cierres.
 */
async function openCashClosing(date = today()) {
    // Un reembolso de hoy puede ser de una reserva de hace meses, que no está en memoria.
    let older = [];
    let missing = false;
    try {
        const found = await fs.getDocs(fs.query(fs.collection(fs.db, 'reservations'), fs.where('payment.cashRefundDays', 'array-contains', date)));
        older = found.docs.map((d) => ({ id: d.id, ...d.data() }));
    } catch (error) {
        console.error('[CIERRE] Reembolsos:', error);
        missing = true;
    }
    const data = cashClosing({ reservations: mergeById(state.reservations, older), sales: state.sales, expenses: state.expenses, date });
    modal(`
        <span class="eyebrow">VENTAS</span>
        <h2>CIERRE DE CAJA</h2>
        <form id="cashForm">
            <label>DÍA<input id="cashDate" type="date" value="${esc(date)}" max="${esc(today())}" min="${esc(state.liveStart || '')}" required></label>
            <dl class="cash-lines">
                <div><dt>Reservas cobradas en efectivo</dt><dd>${money(data.reservationsCash)}</dd></div>
                <div><dt>Ventas en efectivo</dt><dd>${money(data.salesCash)}</dd></div>
                ${data.expensesCash ? `<div><dt>Gastos pagados de la caja</dt><dd>− ${money(data.expensesCash)}</dd></div>` : ''}
                ${data.refundsCash ? `<div><dt>Reembolsos en efectivo</dt><dd>− ${money(data.refundsCash)}</dd></div>` : ''}
                <div class="cash-total"><dt>TIENE QUE HABER</dt><dd>${money(data.expected)}</dd></div>
                ${data.fromFund ? `<div><dt>Salió del fondo de caja, hay que reponerlo</dt><dd>${money(data.fromFund)}</dd></div>` : ''}
            </dl>
            ${missing ? '<p class="form-warn">No se pudieron revisar los reembolsos de reservas viejas. Cerrá y abrí de nuevo antes de guardar.</p>' : ''}
            ${
                data.unpaid.length
                    ? `<div class="cash-unpaid"><strong>${plural(data.unpaid.length, 'RESERVA SIN MARCAR COMO PAGADA', 'RESERVAS SIN MARCAR COMO PAGADAS')}</strong>
                        <p>No están sumadas. Si ya pagaron, abrilas y tocá MARCAR PAGADA.</p>
                        ${data.unpaid.map((r) => `<button type="button" class="cash-unpaid-row" data-cash-open="${esc(r.id)}"><span>${esc(ftime(r.time))} · ${esc(r.label)}</span><b>${money(r.total)}</b></button>`).join('')}</div>`
                    : ''
            }
            <label>EFECTIVO CONTADO (SIN EL FONDO DE CAJA)<input id="cashCounted" type="number" inputmode="decimal" min="0" step="0.01" required></label>
            <p id="cashDiff" class="cash-diff" role="status"></p>
            <label>NOTA (OPCIONAL)<input id="cashNote" type="text" maxlength="120" autocomplete="off"></label>
            <button class="primary" type="submit">GUARDAR CIERRE</button>
        </form>
        <div id="cashHistory" class="cash-history"></div>
    `);
    loadCashHistory(date);

    const difference = () => cashDifference(data.expected, $('#cashCounted').value);
    $('#cashDate').onchange = (e) => e.target.value && openCashClosing(e.target.value);
    $('#cashCounted').oninput = () => {
        const diff = difference();
        const box = $('#cashDiff');
        box.className = `cash-diff ${diff === null ? '' : diff === 0 ? 'ok' : 'off'}`;
        box.textContent = diff === null ? '' : diff === 0 ? 'CUADRA' : diff > 0 ? `SOBRAN ${money(diff)}` : `FALTAN ${money(-diff)}`;
    };
    $$('[data-cash-open]').forEach(
        (b) =>
            (b.onclick = () => {
                closeModal();
                hooks.openReservation(b.dataset.cashOpen);
            })
    );
    $('#cashForm').onsubmit = async (e) => {
        e.preventDefault();
        const diff = difference();
        if (diff === null) return toast('Poné cuánto efectivo contaste.', 'error');
        const counted = Number($('#cashCounted').value);
        const note = $('#cashNote').value.trim();
        const details = [
            `Tenía que haber ${money(data.expected)}`,
            `contado ${money(counted)}`,
            diff === 0 ? 'cuadra' : diff > 0 ? `sobran ${money(diff)}` : `faltan ${money(-diff)}`,
            data.expensesCash ? `gastos de la caja ${money(data.expensesCash)}` : '',
            data.refundsCash ? `reembolsos ${money(data.refundsCash)}` : '',
            data.fromFund ? `del fondo ${money(data.fromFund)}` : '',
            data.unpaid.length ? plural(data.unpaid.length, 'reserva sin marcar', 'reservas sin marcar') : '',
            note
        ].filter(Boolean).join(' · ');
        const ok = await withBusy(
            e.submitter || $('#cashForm button[type="submit"]'),
            'GUARDANDO...',
            () =>
                fs.addDoc(fs.collection(fs.db, 'adminLog'), {
                    ...logEntry({ action: 'cashClose', admin: state.currentUser, target: { type: 'cash', id: date, label: `Caja del ${fdate(date)}` }, details }),
                    at: fs.serverTimestamp()
                }),
            { success: 'Cierre de caja guardado.', error: 'No se pudo guardar el cierre.' }
        );
        if (!ok) return;
        hooks.onLogged();
        closeModal();
    };
}

// Los cierres ya guardados de ese día (un solo filtro: no necesita índice).
async function loadCashHistory(date) {
    try {
        const snap = await fs.getDocs(fs.query(fs.collection(fs.db, 'adminLog'), fs.where('targetId', '==', date)));
        const box = $('#cashHistory');
        const list = snap.docs.map((d) => d.data()).filter((x) => x.action === 'cashClose' && x.targetId === date);
        if (!box || $('#cashDate')?.value !== date || !list.length) return;
        box.innerHTML = `<strong>YA SE CERRÓ</strong>${list
            .sort((a, b) => (toDate(a.at) || 0) - (toDate(b.at) || 0))
            .map((x) => `<p>${esc(toDate(x.at) ? timeOf(toDate(x.at)) : '')} · ${esc(x.adminEmail || '')}<br>${esc(x.details)}</p>`)
            .join('')}`;
    } catch (error) {
        console.warn('[CAJA] No se pudieron leer los cierres anteriores:', error?.code || error);
    }
}

/* ---------------- ocupación ---------------- */

/*
 * OCUPACIÓN: simuladores ocupados en promedio por día y hora en las
 * últimas 4, 8 o 12 semanas (sin hoy). Se lee una vez por sesión (12
 * semanas de reservas) y los botones solo cambian el rango.
 */
export async function loadHeatmap({ ifNeeded = false } = {}) {
    if (heatLoading || (ifNeeded && heatReservations)) return;
    heatLoading = true;
    $('#heatmap').innerHTML = '<p class="settings-description">Cargando…</p>';
    try {
        const to = today();
        const snap = await fs.getDocs(
            fs.query(fs.collection(fs.db, 'reservations'), fs.where('date', '>=', addDays(to, -84)), fs.where('date', '<', to))
        );
        heatReservations = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderHeatmap();
    } catch (error) {
        console.error('[OCUPACIÓN]', error);
        heatReservations = null;
        $('#heatmap').innerHTML = '<p class="settings-description">No se pudo cargar la ocupación.</p>';
    } finally {
        heatLoading = false;
    }
}

function renderHeatmap() {
    if (!heatReservations) return;
    const to = today();
    const { cells, hours } = occupancyHeatmap(heatReservations, { from: addDays(to, -7 * heatWeeks), to });
    const box = $('#heatmap');
    if (!hours.length) {
        box.innerHTML = '<p class="settings-description">No hay reservas aprobadas en estas semanas.</p>';
        return;
    }
    const rigTotal = Math.max(1, activeRigs().length);
    const rowsHours = [];
    for (let h = hours[0]; h <= hours[hours.length - 1]; h += 1) rowsHours.push(h);
    const label = (h) => ftime(`${String(h).padStart(2, '0')}:00`);

    box.innerHTML = `<table class="heat-table">
        <thead><tr><th></th>${HEAT_WEEKDAYS.map((d) => `<th>${DAY_SHORT[d]}</th>`).join('')}</tr></thead>
        <tbody>${rowsHours
            .map(
                (h) =>
                    `<tr><th>${esc(label(h))}</th>${HEAT_WEEKDAYS.map((d) => {
                        const value = cells[d]?.[h] || 0;
                        const level = Math.min(1, value / rigTotal);
                        return `<td style="--heat:${level.toFixed(2)}" title="${DAY_SHORT[d]} ${esc(label(h))}: ${value} de ${rigTotal} simuladores en promedio">${value ? value.toLocaleString('es-HN') : ''}</td>`;
                    }).join('')}</tr>`
            )
            .join('')}</tbody>
    </table>`;
}

/* ---------------- nueva venta ---------------- */

function openNewSale() {
    const activeProducts = state.products.filter((product) => product.active !== false);

    modal(`
        <span class="eyebrow">VENTA ADMINISTRATIVA</span>
        <h2>NUEVA VENTA</h2>
        <form id="saleForm">
            <label>PRODUCTO
                <select id="saleProduct">
                    <option value="">OTRO / MANUAL</option>
                    ${activeProducts.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} — ${money(p.price)}</option>`).join('')}
                </select>
            </label>
            <label>PRODUCTO / CONCEPTO<input id="sd" required autocomplete="off"></label>
            <p id="saleStock" class="settings-description" role="status"></p>
            <div class="form-row">
                <label>CANTIDAD<input id="sq" type="number" min="1" step="1" value="1" required></label>
                <label>PRECIO UNITARIO<input id="sp" type="number" min="0" step="0.01" required></label>
            </div>
            <label>MÉTODO
                <select id="sm">
                    <option value="efectivo">EFECTIVO</option>
                    <option value="transferencia">TRANSFERENCIA</option>
                    <option value="tarjeta">TARJETA</option>
                </select>
            </label>
            <div class="manual-total"><span>TOTAL</span><strong id="saleTotal">L 0</strong></div>
            <button class="primary" type="submit">REGISTRAR VENTA</button>
        </form>
    `);

    const calculate = () => {
        $('#saleTotal').textContent = money((Number($('#sq').value) || 0) * (Number($('#sp').value) || 0));
    };
    $('#saleProduct').onchange = (e) => {
        const product = state.products.find((p) => p.id === e.target.value);
        $('#sd').value = product ? product.name : '';
        $('#sp').value = product ? Number(product.price || 0) : '';
        const item = itemOfProduct(product?.id);
        $('#saleStock').textContent = item ? (item.quantity > 0 ? `En inventario: ${item.quantity}` : 'Según el inventario no hay. Podés venderlo igual.') : '';
        calculate();
    };
    $('#sq').oninput = calculate;
    $('#sp').oninput = calculate;
    $('#saleProduct').focus();

    $('#saleForm').onsubmit = async (e) => {
        e.preventDefault();
        const quantity = Number($('#sq').value);
        const unitPrice = Number($('#sp').value);
        if (!(quantity > 0) || !(unitPrice >= 0)) return toast('Revisá la cantidad y el precio.', 'error');
        const total = Math.round(quantity * unitPrice * 100) / 100;
        const description = $('#sd').value.trim();
        const paymentMethod = $('#sm').value;
        const productId = $('#saleProduct').value || null;
        const ok = await withBusy(
            e.currentTarget.querySelector('button[type="submit"]'),
            'REGISTRANDO...',
            () =>
                addWithStock('sales', {
                    type: 'manual',
                    productId,
                    description,
                    quantity,
                    unitPrice,
                    total,
                    paymentMethod,
                    createdBy: state.currentUser.uid,
                    createdByEmail: state.currentUser.email || null,
                    createdAt: fs.serverTimestamp()
                }, itemOfProduct(productId)?.id, { change: -quantity, reason: 'venta' }),
            { success: `Venta registrada: ${money(total)}.`, error: 'No se pudo registrar la venta.' }
        );
        if (!ok) return;
        logAction('saleCreate', { type: 'sale', label: saleDescription({ description, quantity }) }, `${money(total)} · ${paymentLabel(paymentMethod)}`);
        closeModal();
    };
}

/* ---------------- productos ---------------- */

const productTarget = (p) => ({ type: 'product', id: p?.id, label: p?.name || 'Producto' });

export function onProductsChanged() {
    if (productsModalOpen) renderProductsModal();
}

function renderProductsModal() {
    const scroll = $('.product-admin-list')?.scrollTop || 0;
    const products = state.products;
    modal(
        `
        <span class="eyebrow">CATÁLOGO INTERNO</span>
        <h2>PRODUCTOS</h2>
        <form id="productForm">
            <div class="form-row">
                <label>NOMBRE<input id="productName" required autocomplete="off"></label>
                <label>PRECIO<input id="productPrice" type="number" min="0" step="0.01" required></label>
            </div>
            <button class="primary" type="submit">AGREGAR PRODUCTO</button>
        </form>
        <div class="product-admin-list">
            ${
                products.length
                    ? products
                          .map(
                              (p) => `<form class="product-admin-item${p.active === false ? ' inactive' : ''}" data-product="${esc(p.id)}">
                                <input name="name" value="${esc(p.name)}" required aria-label="Nombre">
                                <input name="price" type="number" min="0" step="0.01" value="${esc(p.price)}" required aria-label="Precio">
                                <div class="product-actions">
                                    <button type="submit" class="mini">GUARDAR</button>
                                    <button type="button" class="mini" data-toggle>${p.active === false ? 'ACTIVAR' : 'DESACTIVAR'}</button>
                                    <button type="button" class="danger mini" data-delete>ELIMINAR</button>
                                </div>
                            </form>`
                          )
                          .join('')
                    : '<div class="empty-admin">NO HAY PRODUCTOS CREADOS</div>'
            }
        </div>
        <p class="settings-description">Los productos desactivados no aparecen en NUEVA VENTA, pero las ventas ya registradas no cambian.</p>
    `,
        { onClose: () => (productsModalOpen = false) }
    );
    productsModalOpen = true;
    const list = $('.product-admin-list');
    if (list) list.scrollTop = scroll;

    $('#productForm').onsubmit = async (e) => {
        e.preventDefault();
        const name = $('#productName').value.trim();
        const price = Number($('#productPrice').value);
        if (!name || !(price >= 0)) return toast('Revisá el nombre y el precio.', 'error');
        const ok = await withBusy(
            e.currentTarget.querySelector('button[type="submit"]'),
            'AGREGANDO...',
            () =>
                fs.addDoc(fs.collection(fs.db, 'products'), {
                    name,
                    price,
                    active: true,
                    createdBy: state.currentUser.uid,
                    createdAt: fs.serverTimestamp(),
                    updatedAt: fs.serverTimestamp()
                }),
            { success: `${name} agregado.`, error: 'No se pudo agregar el producto.' }
        );
        if (ok) logAction('productCreate', { type: 'product', label: name }, money(price));
    };

    $$('.product-admin-item').forEach((item) => {
        const id = item.dataset.product;
        const product = products.find((p) => p.id === id);
        item.onsubmit = async (e) => {
            e.preventDefault();
            const name = item.elements.name.value.trim();
            const price = Number(item.elements.price.value);
            if (!name || !(price >= 0)) return toast('Revisá el nombre y el precio.', 'error');
            const ok = await withBusy(
                item.querySelector('button[type="submit"]'),
                '...',
                () => fs.updateDoc(fs.doc(fs.db, 'products', id), { name, price, updatedAt: fs.serverTimestamp() }),
                { success: 'Producto actualizado.', error: 'No se pudo actualizar el producto.' }
            );
            if (ok) {
                const changes = [
                    product?.name !== name ? `${product?.name} → ${name}` : '',
                    Number(product?.price) !== price ? `${money(product?.price)} → ${money(price)}` : ''
                ].filter(Boolean);
                logAction('productUpdate', productTarget({ id, name }), changes.join(' · ') || 'Sin cambios');
            }
        };
        item.querySelector('[data-toggle]').onclick = async (e) => {
            const activating = product?.active === false;
            const ok = await withBusy(
                e.currentTarget,
                '...',
                () => fs.updateDoc(fs.doc(fs.db, 'products', id), { active: activating, updatedAt: fs.serverTimestamp() }),
                { success: activating ? 'Producto activado.' : 'Producto desactivado.', error: 'No se pudo cambiar el producto.' }
            );
            if (ok) logAction('productToggle', productTarget(product), activating ? 'Activado' : 'Desactivado');
        };
        item.querySelector('[data-delete]').onclick = async (e) => {
            const button = e.currentTarget;
            const answer = await confirmDialog({
                title: '¿ELIMINAR PRODUCTO?',
                message: `${product?.name || ''}. Si solo no lo vendés por ahora, mejor desactivalo.`,
                confirmLabel: 'ELIMINAR',
                danger: true
            });
            if (!answer) return;
            const ok = await withBusy(button, '...', () => fs.deleteDoc(fs.doc(fs.db, 'products', id)), {
                success: 'Producto eliminado.',
                error: 'No se pudo eliminar el producto.'
            });
            if (ok) logAction('productDelete', productTarget(product));
        };
    });
}
