/*
 * INVENTARIO: todo lo que hay en el local, cuánto queda y qué hay que
 * comprar. Los cálculos están en js/inventory-logic.js.
 */
import { esc } from './html-safety.js';
import { AREAS, REASONS, applyMove, areaLabel, buildItem, filterItems, inventoryCsv, mustBuy, parseMove, reasonLabel } from './inventory-logic.js';
import { moveStock } from './inventory-writes.js';
import { $, $$, closeModal, downloadCsv, fs, logAction, modal, state, today } from './panel.js';
import { exportPcs, exportPlan, openPc, openUpgrade, renderPcs, renderPlan, setupPcs } from './pcs-view.js';
import { confirmDialog, toast, withBusy } from './ui.js';

/* ARTÍCULOS, PCS y PLAN DE MEJORAS: cada una con su botón de crear y su CSV. */
const TABS = {
    articulos: { add: 'NUEVO ARTÍCULO', open: () => openItem(), save: () => downloadCsv(inventoryCsv(filterItems(state.inventory)), `inventario_inercia_${today()}.csv`), count: () => state.inventory.length },
    pcs: { add: 'NUEVA PC', open: () => openPc(), save: exportPcs, count: () => state.pcs.length },
    plan: { add: 'NUEVA COMPRA', open: () => openUpgrade(), save: exportPlan, count: () => state.pcs.length }
};
let tab = 'articulos';

function showTab(next) {
    tab = next;
    $$('[data-inventory-tab]').forEach((b) => {
        b.classList.toggle('active', b.dataset.inventoryTab === tab);
        b.setAttribute('aria-pressed', b.dataset.inventoryTab === tab);
    });
    $$('[data-inventory-panel]').forEach((x) => (x.hidden = x.dataset.inventoryPanel !== tab));
    $('#newItemBtn').textContent = TABS[tab].add;
    $('#exportInventoryBtn').disabled = !TABS[tab].count();
}

let area = '';
let text = '';

export function forgetInventory() {
    area = '';
    text = '';
    $('#inventorySearch').value = '';
    showTab('articulos');
}

const target = (x) => ({ type: 'inventory', id: x.id, label: x.name });
const signed = (n) => (n > 0 ? `+${n}` : String(n).replace('-', '−'));

export function renderInventory() {
    if (!state.currentUser) return;
    const items = state.inventory;
    const buy = items.filter(mustBuy).length;
    const count = (key) => filterItems(items, { area: key }).length;
    const filters = [['', 'TODO', items.length], ['comprar', 'POR COMPRAR', buy], ...Object.entries(AREAS).map(([key, label]) => [key, label, count(key)])];
    if (area && !filters.some(([key, , n]) => key === area && n)) area = '';
    $('#inventoryFilters').innerHTML = filters
        .filter(([key, , n]) => !key || n)
        .map(([key, label, n]) => `<button type="button" class="filter${key === area ? ' active' : ''}" data-area="${key}" aria-pressed="${key === area}">${label} ${n}</button>`)
        .join('');

    const shown = filterItems(items, { area, text });
    const empty = state.inventoryError
        ? state.inventoryError === 'permission-denied'
            ? 'Falta publicar las reglas de la base de datos para usar INVENTARIO.'
            : 'No se pudo cargar el inventario. Recargá la página.'
        : !state.inventoryLoaded ? 'Cargando…' : items.length ? 'No hay nada con esa búsqueda.' : 'Todavía no hay nada. Tocá NUEVO ARTÍCULO para empezar.';
    $('#inventoryTable').innerHTML = shown.length
        ? shown
              .map((x) => `<tr class="${mustBuy(x) ? 'low' : ''}">
                <td><span>${esc(x.name)}${x.place ? `<br><small>${esc(x.place)}</small>` : ''}</span></td>
                <td>${esc(areaLabel(x.area))}</td>
                <td class="stock">${esc(x.quantity)}</td>
                <td>${mustBuy(x) ? '<b class="buy">COMPRAR</b>' : ''}</td>
                <td class="row-actions"><button type="button" class="mini" data-move="${esc(x.id)}">MOVER</button><button type="button" class="mini ghost" data-edit-item="${esc(x.id)}">EDITAR</button></td>
            </tr>`)
              .join('')
        : `<tr><td colspan="5">${empty}</td></tr>`;
    $('#exportInventoryBtn').disabled = !TABS[tab].count();
    renderPcs();
    renderPlan();
}

/* ---------- mover ---------- */

const optionsOf = (entries, selected = '') =>
    entries.map(([value, label]) => `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');

const historyHtml = (x) =>
    (x.recent || []).length
        ? `<h3>ÚLTIMOS MOVIMIENTOS</h3><ul class="moves">${x.recent
              .map((m) => `<li><b>${signed(m.change)}</b><span>${esc(reasonLabel(m.reason))}${m.note ? `, ${esc(m.note)}` : ''}<small>${esc(new Date(m.at).toLocaleString('es-HN', { dateStyle: 'short', timeStyle: 'short' }))}, ${esc(m.by || '—')}</small></span><em>${esc(m.after)}</em></li>`)
              .join('')}</ul>`
        : '';

function openMove(id) {
    const item = state.inventory.find((x) => x.id === id);
    if (!item) return;
    let kind = 'out';
    modal(`
        <span class="eyebrow">INVENTARIO</span>
        <h2>${esc(item.name)}</h2>
        <p class="stock-now">HAY <b>${esc(item.quantity)}</b></p>
        <form id="moveForm">
            <div class="segmented" role="group" aria-label="Movimiento">
                <button type="button" class="filter" data-kind="out">SALIÓ</button><button type="button" class="filter" data-kind="in">ENTRÓ</button><button type="button" class="filter" data-kind="count">CONTEO</button>
            </div>
            <div class="form-row">
                <label><span id="moveLabel"></span><input name="amount" type="number" inputmode="numeric" min="0" step="1" required></label>
                <label id="reasonRow">MOTIVO<select name="reason"></select></label>
            </div>
            <label>NOTA (OPCIONAL)<input name="note" maxlength="120" autocomplete="off"></label>
            <button class="primary" type="submit">GUARDAR</button>
        </form>
        ${historyHtml(item)}`);
    const form = $('#moveForm');
    const choose = (next) => {
        kind = next;
        $$('#moveForm [data-kind]').forEach((b) => {
            b.classList.toggle('active', b.dataset.kind === kind);
            b.setAttribute('aria-pressed', b.dataset.kind === kind);
        });
        $('#moveLabel').textContent = kind === 'count' ? 'CUÁNTOS HAY DE VERDAD' : 'CANTIDAD';
        $('#reasonRow').hidden = kind === 'count';
        if (kind !== 'count') form.elements.reason.innerHTML = optionsOf(Object.entries(REASONS[kind]));
        form.elements.amount.focus();
    };
    $$('#moveForm [data-kind]').forEach((b) => (b.onclick = () => choose(b.dataset.kind)));
    choose('out');
    form.onsubmit = async (event) => {
        event.preventDefault();
        const now = state.inventory.find((x) => x.id === id);
        if (!now) return toast('Ese artículo ya no existe.', 'error');
        const { error, ...move } = parseMove({ kind, amount: form.elements.amount.value, reason: form.elements.reason.value }, now.quantity);
        if (error) return toast(error, 'error');
        const note = form.elements.note.value.trim();
        let result = null;
        const ok = await withBusy(form.querySelector('.primary'), 'GUARDANDO...', async () => { result = await moveStock(id, { ...move, note }); }, {
            error: 'No se pudo guardar el movimiento.'
        });
        if (!ok) return;
        if (!result) return toast('Ese artículo ya no existe.', 'error');
        toast(`${now.name}: quedan ${result.quantity}.`);
        logAction('inventoryMove', target(now), [signed(result.change), reasonLabel(move.reason), `quedan ${result.quantity}`, note].filter(Boolean).join(' · '));
        closeModal();
    };
}

/* ---------- crear y editar ---------- */

function openItem(id = null) {
    const item = id ? state.inventory.find((x) => x.id === id) : null;
    if (id && !item) return;
    const used = new Set(state.inventory.filter((x) => x.id !== id).map((x) => x.productId));
    const products = state.products.filter((p) => !used.has(p.id));
    modal(`
        <span class="eyebrow">INVENTARIO</span>
        <h2>${item ? 'EDITAR ARTÍCULO' : 'NUEVO ARTÍCULO'}</h2>
        <form id="itemForm">
            <label>NOMBRE<input name="name" maxlength="80" required autocomplete="off" value="${esc(item?.name || '')}"></label>
            <div class="form-row">
                <label>ÁREA<select name="area">${optionsOf(Object.entries(AREAS), item?.area || 'equipo')}</select></label>
                <label>DÓNDE ESTÁ (OPCIONAL)<input name="place" maxlength="60" autocomplete="off" value="${esc(item?.place || '')}"></label>
            </div>
            <label id="productRow">SE VENDE COMO<select name="productId"><option value="">NO SE DESCUENTA SOLO</option>${optionsOf(products.map((p) => [p.id, p.name]), item?.productId || '')}</select></label>
            <div class="form-row">
                ${item ? '' : '<label>CUÁNTOS HAY<input name="quantity" type="number" inputmode="numeric" min="0" step="1" required></label>'}
                <label>AVISAR CUANDO QUEDEN (0 = NUNCA)<input name="minimum" type="number" inputmode="numeric" min="0" step="1" value="${esc(item?.minimum ?? 0)}"></label>
            </div>
            <button class="primary" type="submit">${item ? 'GUARDAR' : 'AGREGAR'}</button>
            ${item ? '<button class="danger" type="button" id="deleteItemBtn">ELIMINAR</button>' : ''}
        </form>`);
    const form = $('#itemForm');
    const showProduct = () => { $('#productRow').hidden = form.elements.area.value !== 'venta'; };
    form.elements.area.onchange = showProduct;
    showProduct();
    form.elements.name.focus();
    form.onsubmit = async (event) => {
        event.preventDefault();
        const { doc, error } = buildItem(Object.fromEntries(new FormData(form)), { isNew: !item });
        if (error) return toast(error, 'error');
        const by = state.currentUser.email || null;
        const ok = await withBusy(
            form.querySelector('.primary'),
            'GUARDANDO...',
            () =>
                item
                    ? fs.updateDoc(fs.doc(fs.db, 'inventory', id), { ...doc, updatedAt: fs.serverTimestamp() })
                    : fs.addDoc(fs.collection(fs.db, 'inventory'), {
                          ...doc,
                          recent: applyMove({ quantity: 0 }, { count: doc.quantity, reason: 'alta', by, at: new Date().toISOString() }).recent,
                          createdBy: state.currentUser.uid,
                          createdByEmail: by,
                          createdAt: fs.serverTimestamp()
                      }),
            { success: item ? 'Cambios guardados.' : `${doc.name} agregado.`, error: 'No se pudo guardar.' }
        );
        if (!ok) return;
        logAction(item ? 'inventoryUpdate' : 'inventoryCreate', { type: 'inventory', id, label: doc.name }, item ? '' : `hay ${doc.quantity}`);
        closeModal();
    };
    if (item) $('#deleteItemBtn').onclick = () => deleteItem(item);
}

async function deleteItem(item) {
    const answer = await confirmDialog({
        title: '¿ELIMINAR DEL INVENTARIO?',
        message: `${item.name}. Se borra con sus movimientos. Si solo se terminó, dejalo en 0.`,
        confirmLabel: 'ELIMINAR',
        danger: true
    });
    if (!answer) return;
    const ok = await withBusy($('#deleteItemBtn'), '...', () => fs.deleteDoc(fs.doc(fs.db, 'inventory', item.id)), {
        success: `${item.name} eliminado.`,
        error: 'No se pudo eliminar.'
    });
    if (!ok) return;
    logAction('inventoryDelete', target(item), `había ${item.quantity}`);
    closeModal();
}

export function setupInventory() {
    $('#newItemBtn').onclick = () => TABS[tab].open();
    $('#exportInventoryBtn').onclick = () => TABS[tab].save();
    $$('[data-inventory-tab]').forEach((b) => (b.onclick = () => showTab(b.dataset.inventoryTab)));
    setupPcs();
    $('#inventorySearch').oninput = (event) => {
        text = event.target.value;
        renderInventory();
    };
    $('#view-inventario').addEventListener('click', (event) => {
        const at = (selector) => event.target.closest(selector);
        if (at('[data-move]')) openMove(at('[data-move]').dataset.move);
        else if (at('[data-edit-item]')) openItem(at('[data-edit-item]').dataset.editItem);
        else if (at('[data-area]')) {
            area = at('[data-area]').dataset.area;
            renderInventory();
        }
    });
}
