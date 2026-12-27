/*
 * INVENTARIO > PCS (una ficha por computadora) y PLAN DE MEJORAS (qué
 * comprar, para cuál y en qué mes). Los cálculos están en js/pc-logic.js.
 */
import { money } from './format.js';
import { esc } from './html-safety.js';
import {
    CHANGES, PART_AREAS, PART_STATUS, PLAN_ID, addRecent, buildPc, buildUpgrade, diskOf, estimateOf, monthLabel, nextUpgrade, pcChanges, pcsCsv, planCsv, planMonths, planTotals
} from './pc-logic.js';
import { $, closeModal, downloadCsv, fs, logAction, modal, state, today } from './panel.js';
import { confirmDialog, toast, withBusy } from './ui.js';

const pcRef = (id) => fs.doc(fs.db, 'inventory', id);
const target = (pc) => ({ type: 'inventory', id: pc.id, label: pc.name });
const stamp = () => ({ by: state.currentUser.email || null, at: new Date().toISOString() });
const freeGoal = () => Number(state.pcPlan?.freeGoal) || 15;
const options = (entries, selected) => entries.map(([value, label]) => `<option value="${esc(value)}"${value === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');

const emptyText = () =>
    state.inventoryError ? 'No se pudo cargar el inventario. Recargá la página.' : !state.inventoryLoaded ? 'Cargando…' : '';

/* ---------- fichas ---------- */

function pcCard(pc) {
    const disk = diskOf(pc, freeGoal());
    const next = nextUpgrade(pc);
    const line = (label, value, extra = '') => `<div><dt>${label}</dt><dd>${value ? `${esc(value)}${extra ? ` <small>${esc(extra)}</small>` : ''}` : '<span class="no-data">Sin dato</span>'}</dd></div>`;
    return `<article class="pc">
        <header><h3>${esc(pc.name)}</h3>${pc.change ? `<span class="pc-need need-${esc(pc.change)}">${esc(CHANGES[pc.change] || '')}</span>` : ''}</header>
        <dl>
            ${line('PROCESADOR', pc.cpu, pc.ghz ? `${pc.ghz} GHz` : '')}
            ${line('RAM', pc.ram ? `${pc.ram} GB` : '', pc.ramSpeed ? `${pc.ramSpeed} MT/s` : '')}
            ${line('GPU', pc.gpu, pc.vram ? `${pc.vram} GB` : '')}
            ${line('PLACA', pc.board)}
        </dl>
        ${disk
            ? `<div class="pc-disk${disk.low ? ' low' : ''}"><p><b>DISCO</b><span>${esc(disk.free)} GB libres de ${esc(pc.disk)}</span></p><div class="pc-bar" role="img" aria-label="${disk.used}% usado"><i style="width:${disk.used}%"></i></div></div>`
            : '<div class="pc-disk"><p><b>DISCO</b><span class="no-data">Sin dato</span></p></div>'}
        ${pc.note ? `<p class="pc-note"><b>FALTA MEJORAR</b>${esc(pc.note)}</p>` : ''}
        ${next ? `<p class="pc-note"><b>SIGUE EN ${esc(monthLabel(next.month))}</b>${esc(next.part)}, ${money(estimateOf(next))}</p>` : ''}
        <button type="button" class="ghost" data-pc="${esc(pc.id)}">ACTUALIZAR</button>
    </article>`;
}

export function renderPcs() {
    const box = $('#pcList');
    if (!box || !state.currentUser) return;
    const waiting = emptyText();
    // Las del Sheets llevan id pc-...; las que se crean acá, uno al azar.
    const canLoad = !waiting && !state.pcs.some((pc) => pc.id.startsWith('pc-'));
    box.innerHTML = waiting
        ? `<p class="settings-description">${waiting}</p>`
        : `${canLoad ? '<div class="card pc-load"><div><h3>TRAER EL SHEETS</h3><p class="settings-description">Carga las 9 PCs y el plan de mejoras de “Inventario de simuladores”. Se hace una sola vez; después se edita acá.</p></div><button type="button" class="primary" data-load-sheet>CARGAR EL SHEETS</button></div>' : ''}
           ${state.pcs.length ? `<div class="pcs">${state.pcs.map(pcCard).join('')}</div>` : canLoad ? '' : '<p class="settings-description">Todavía no hay PCs. Tocá NUEVA PC.</p>'}`;
}

async function loadSheet(button) {
    const ok = await withBusy(button, 'CARGANDO...', async () => {
        const { SHEET_PCS, SHEET_PLAN } = await import('./pc-sheet.js');
        const batch = fs.writeBatch(fs.db);
        const by = { createdBy: state.currentUser.uid, createdByEmail: state.currentUser.email || null, createdAt: fs.serverTimestamp() };
        for (const { id, ...pc } of SHEET_PCS) batch.set(pcRef(id), { kind: 'pc', quantity: 1, ...pc, recent: addRecent(null, 'Cargada del Sheets', stamp()), ...by });
        batch.set(pcRef(PLAN_ID), { kind: 'plan', quantity: 0, name: 'Plan de mejoras', ...SHEET_PLAN, ...by });
        await batch.commit();
    }, { success: 'Listo: las PCs y el plan ya están en el panel.', error: 'No se pudo cargar.' });
    if (ok) logAction('inventoryCreate', { type: 'inventory', id: PLAN_ID, label: 'PCs y plan de mejoras' }, 'Cargado del Sheets');
}

export function openPc(id = null) {
    const pc = id ? state.pcs.find((x) => x.id === id) : null;
    if (id && !pc) return;
    const value = (key) => esc(pc?.[key] ?? '');
    const field = (key, label, extra = '') => `<label>${label}<input name="${key}" autocomplete="off" value="${value(key)}" ${extra}></label>`;
    const number = (key, label) => field(key, label, 'type="number" inputmode="decimal" min="0" step="any"');
    modal(`
        <span class="eyebrow">INVENTARIO</span>
        <h2>${pc ? esc(pc.name) : 'NUEVA PC'}</h2>
        <form id="pcForm">
            ${field('name', 'NOMBRE', 'maxlength="60" required placeholder="Standard 8"')}
            <div class="form-row pc-wide">${field('cpu', 'PROCESADOR', 'maxlength="80"')}${number('ghz', 'GHZ')}</div>
            <div class="form-row pc-wide">${field('gpu', 'GPU', 'maxlength="80"')}${number('vram', 'VRAM (GB)')}</div>
            <div class="form-row">${number('ram', 'RAM (GB)')}${number('ramSpeed', 'VELOCIDAD (MT/S)')}</div>
            <div class="form-row">${number('disk', 'DISCO (GB)')}${number('diskUsed', 'DISCO USADO (GB)')}</div>
            ${field('board', 'PLACA O MODELO', 'maxlength="80"')}
            <label>QUÉ NECESITA<select name="change">${options(Object.entries(CHANGES), pc?.change || '')}</select></label>
            <label>FALTA MEJORAR<textarea name="note" rows="2" maxlength="400">${value('note')}</textarea></label>
            <button class="primary" type="submit">${pc ? 'GUARDAR' : 'AGREGAR'}</button>
            ${pc ? '<button class="danger" type="button" id="deletePcBtn">ELIMINAR</button>' : ''}
        </form>
        ${pc?.recent?.length ? `<h3>CAMBIOS</h3><ul class="pc-history">${pc.recent.map((x) => `<li>${esc(x.what)}<small>${esc(new Date(x.at).toLocaleString('es-HN', { dateStyle: 'short', timeStyle: 'short' }))}, ${esc(x.by || '—')}</small></li>`).join('')}</ul>` : ''}`);
    const form = $('#pcForm');
    if (!pc) form.elements.name.focus();
    form.onsubmit = async (event) => {
        event.preventDefault();
        const { doc, error } = buildPc(Object.fromEntries(new FormData(form)), state.pcs.filter((x) => x.id !== id));
        if (error) return toast(error, 'error');
        const now = pc && (state.pcs.find((x) => x.id === id) || pc);
        const changes = pc ? pcChanges(now, doc) : [];
        if (pc && !changes.length) return closeModal();
        const ok = await withBusy(form.querySelector('.primary'), 'GUARDANDO...', () =>
            pc
                ? fs.updateDoc(pcRef(id), { ...doc, recent: addRecent(now, changes.join(' · '), stamp()), updatedAt: fs.serverTimestamp() })
                : fs.addDoc(fs.collection(fs.db, 'inventory'), {
                      kind: 'pc', quantity: 1, ...doc, upgrades: [], recent: addRecent(null, 'Agregada', stamp()),
                      createdBy: state.currentUser.uid, createdByEmail: state.currentUser.email || null, createdAt: fs.serverTimestamp()
                  }),
        { success: pc ? `${doc.name} actualizada.` : `${doc.name} agregada.`, error: 'No se pudo guardar.' });
        if (!ok) return;
        logAction(pc ? 'inventoryUpdate' : 'inventoryCreate', { type: 'inventory', id, label: doc.name }, changes.join(' · '));
        closeModal();
    };
    if (pc) $('#deletePcBtn').onclick = () => deletePc(pc);
}

async function deletePc(pc) {
    const n = (pc.upgrades || []).length;
    if (!(await confirmDialog({
        title: `¿ELIMINAR ${pc.name}?`, message: `Se borra su ficha${n ? ` y sus ${n} compras del plan` : ''}. No se puede deshacer.`, confirmLabel: 'ELIMINAR', danger: true
    }))) return;
    const ok = await withBusy($('#deletePcBtn'), '...', () => fs.deleteDoc(pcRef(pc.id)), { success: `${pc.name} eliminada.`, error: 'No se pudo eliminar.' });
    if (!ok) return;
    logAction('inventoryDelete', target(pc));
    closeModal();
}

/* ---------- plan de mejoras ---------- */

const openMonths = new Set();

export function renderPlan() {
    const box = $('#pcPlan');
    if (!box || !state.currentUser) return;
    const waiting = emptyText();
    if (waiting) return void (box.innerHTML = `<p class="settings-description">${waiting}</p>`);
    const plan = state.pcPlan;
    const rows = planMonths(state.pcs, plan);
    const totals = planTotals(rows, plan);
    const metric = (label, value, note) => `<div class="metric"><span>${label}</span><strong>${value}</strong><small>${note}</small></div>`;
    const part = (u) => `<button type="button" class="part ${esc(u.status)}" data-part="${esc(u.pcId)}|${esc(u.id)}">
        <strong>${esc(u.part)}</strong><span>${esc(u.pcName)}${u.optional ? ', solo si hace falta' : ''}</span><b>${money(estimateOf(u))}</b><em>${esc(PART_STATUS[u.status] || '')}${u.spent !== null && u.spent !== undefined ? `<small>Costó ${money(u.spent)}</small>` : ''}</em></button>`;
    box.innerHTML = `
        <div class="metrics plan-metrics">
            ${metric('LO SEGURO', money(totals.baseTotal), 'CON IMPREVISTOS')}
            ${metric('MÁXIMO', money(totals.total), 'SI TODO HACE FALTA')}
            ${metric('GASTADO', money(totals.spent), 'LO YA COMPRADO')}
            <button type="button" class="metric metric-button" data-plan-settings><span>IMPREVISTOS</span><strong>${esc(plan?.reserve ?? 0)}%</strong><small>${plan?.cap ? `TOPE POR MES ${money(plan.cap)}` : 'SIN TOPE POR MES'}</small><em>CAMBIAR</em></button>
        </div>
        ${rows.length ? '' : '<p class="settings-description">Todavía no hay compras en el plan. Tocá NUEVA COMPRA.</p>'}
        ${rows.map((row) => `<details class="plan-month" data-month="${esc(row.month)}"${openMonths.has(row.month) ? ' open' : ''}>
            <summary><b>${esc(monthLabel(row.month))}</b><strong>${esc(row.pc)}<small>${esc([row.phase, row.priority && `prioridad ${row.priority.toLowerCase()}`].filter(Boolean).join(', '))}</small></strong><em>${money(row.total)}${row.over ? `<small class="over">Pasa el tope por ${money(row.over)}</small>` : `<small>Acumulado ${money(row.running)}</small>`}</em></summary>
            ${row.action ? `<p class="plan-action">${esc(row.action)}</p>` : ''}
            <p class="plan-sum">Seguro ${money(row.base)}. Solo si hace falta ${money(row.optional)}. Imprevistos ${money(row.extra)}.${row.spent !== null ? ` Gastado ${money(row.spent)}.` : ''} <button type="button" class="mini ghost" data-edit-month="${esc(row.month)}">EDITAR MES</button></p>
            ${row.parts.map(part).join('')}
        </details>`).join('')}
        ${(plan?.notes || []).length ? `<div class="card plan-notes"><h3>NOTAS DEL PLAN</h3><dl>${plan.notes.map((n) => `<div><dt>${esc(n.title)}</dt><dd>${esc(n.text)}</dd></div>`).join('')}</dl></div>` : ''}`;
}

/* Las compras viven en la ficha de su PC: siempre se lee la última antes de escribir. */
function changeUpgrades(pcId, change) {
    return fs.runTransaction(fs.db, async (tx) => {
        const snap = await tx.get(pcRef(pcId));
        if (!snap.exists()) throw Object.assign(new Error('Esa PC ya no existe.'), { userFacing: true });
        tx.update(pcRef(pcId), { upgrades: change(snap.data().upgrades || []), updatedAt: fs.serverTimestamp() });
    });
}

export function openUpgrade(key = '') {
    const [pcId, id] = key.split('|');
    const pc = state.pcs.find((x) => x.id === pcId);
    const u = pc?.upgrades?.find((x) => x.id === id);
    if (key && !u) return;
    if (!state.pcs.length) return toast('Primero agregá una PC.', 'error');
    const value = (name, fallback = '') => esc(u?.[name] ?? fallback);
    modal(`
        <span class="eyebrow">PLAN DE MEJORAS</span>
        <h2>${u ? 'EDITAR COMPRA' : 'NUEVA COMPRA'}</h2>
        <form id="partForm">
            <label>QUÉ<input name="part" maxlength="120" required autocomplete="off" value="${value('part')}"></label>
            <div class="form-row">
                <label>PARA<select name="pcId"${u ? ' disabled' : ''}>${options(state.pcs.map((x) => [x.id, x.name]), pcId)}</select></label>
                <label>MES<input name="month" type="month" required value="${value('month', today().slice(0, 7))}"></label>
            </div>
            <div class="form-row">
                <label>CATEGORÍA<select name="area">${options([...new Set([...PART_AREAS, ...(u ? [u.area] : [])])].map((x) => [x, x.toUpperCase()]), u?.area || 'Otro')}</select></label>
                <label>ESTADO<select name="status">${options(Object.entries(PART_STATUS), u?.status || 'pendiente')}</select></label>
            </div>
            <div class="form-row three">
                <label>CANTIDAD<input name="qty" type="number" inputmode="numeric" min="1" step="1" required value="${value('qty', 1)}"></label>
                <label>PRECIO (L)<input name="price" type="number" inputmode="decimal" min="0" step="0.01" required value="${value('price')}"></label>
                <label>COSTÓ (L)<input name="spent" type="number" inputmode="decimal" min="0" step="0.01" value="${value('spent')}"></label>
            </div>
            <label class="check"><input name="optional" type="checkbox"${u?.optional ? ' checked' : ''}>SOLO SI HACE FALTA</label>
            <div class="form-row">
                <label>TIENDA<input name="ref" maxlength="80" autocomplete="off" value="${value('ref')}"></label>
                <label>LINK<input name="url" type="url" maxlength="400" placeholder="https://" value="${value('url')}"></label>
            </div>
            ${u?.url && /^https:\/\//.test(u.url) ? `<a class="part-link" href="${esc(u.url)}" target="_blank" rel="noopener noreferrer">VER EN LA TIENDA</a>` : ''}
            <label>NOTA<textarea name="note" rows="3" maxlength="400">${value('note')}</textarea></label>
            <button class="primary" type="submit">${u ? 'GUARDAR' : 'AGREGAR'}</button>
            ${u ? '<button class="danger" type="button" id="deletePartBtn">ELIMINAR</button>' : ''}
        </form>`);
    const form = $('#partForm');
    form.onsubmit = async (event) => {
        event.preventDefault();
        const { doc, error } = buildUpgrade({ ...Object.fromEntries(new FormData(form)), optional: form.elements.optional.checked });
        if (error) return toast(error, 'error');
        const owner = state.pcs.find((x) => x.id === (u ? pcId : form.elements.pcId.value));
        const ok = await withBusy(form.querySelector('.primary'), 'GUARDANDO...', () =>
            changeUpgrades(owner.id, (list) => (u ? list.map((x) => (x.id === id ? { ...x, ...doc } : x)) : [...list, { id: crypto.randomUUID().slice(0, 8), ...doc }])),
        { success: u ? 'Compra guardada.' : 'Compra agregada al plan.', error: 'No se pudo guardar.' });
        if (!ok) return;
        openMonths.add(doc.month);
        logAction('inventoryUpdate', target(owner), [doc.part, PART_STATUS[doc.status], doc.spent !== null ? `costó ${money(doc.spent)}` : ''].filter(Boolean).join(' · '));
        closeModal();
    };
    if (u) $('#deletePartBtn').onclick = async (event) => {
        if (!(await confirmDialog({ title: '¿ELIMINAR DEL PLAN?', message: `${u.part}, para ${pc.name}. Si solo no se va a comprar, ponela como DESCARTADO.`, confirmLabel: 'ELIMINAR', danger: true }))) return;
        const ok = await withBusy(event.target, '...', () => changeUpgrades(pcId, (list) => list.filter((x) => x.id !== id)), { success: 'Compra eliminada.', error: 'No se pudo eliminar.' });
        if (!ok) return;
        logAction('inventoryUpdate', target(pc), `Quitó del plan: ${u.part}`);
        closeModal();
    };
}

const savePlan = (data) => fs.setDoc(pcRef(PLAN_ID), { kind: 'plan', quantity: 0, ...data, updatedAt: fs.serverTimestamp() }, { merge: true });

function openPlanSettings() {
    const plan = state.pcPlan;
    modal(`
        <span class="eyebrow">PLAN DE MEJORAS</span>
        <h2>IMPREVISTOS Y TOPE</h2>
        <form id="planForm">
            <label>IMPREVISTOS (%)<input name="reserve" type="number" min="0" max="100" step="1" required value="${esc(plan?.reserve ?? 10)}"></label>
            <label>TOPE POR MES (L, VACÍO = SIN TOPE)<input name="cap" type="number" min="0" step="1" value="${esc(plan?.cap ?? '')}"></label>
            <label>DISCO LIBRE QUE SE QUIERE (%)<input name="freeGoal" type="number" min="0" max="90" step="1" required value="${esc(plan?.freeGoal ?? 15)}"></label>
            <button class="primary" type="submit">GUARDAR</button>
        </form>`);
    $('#planForm').onsubmit = async (event) => {
        event.preventDefault();
        const form = event.target.elements;
        const data = { reserve: Number(form.reserve.value), freeGoal: Number(form.freeGoal.value), cap: Number(form.cap.value) || null };
        const ok = await withBusy(event.target.querySelector('.primary'), 'GUARDANDO...', () => savePlan(data), { success: 'Plan guardado.', error: 'No se pudo guardar.' });
        if (ok) closeModal();
    };
}

function openMonth(month) {
    const row = planMonths(state.pcs, state.pcPlan).find((x) => x.month === month);
    if (!row) return;
    modal(`
        <span class="eyebrow">PLAN DE MEJORAS</span>
        <h2>${esc(monthLabel(month))}</h2>
        <form id="monthForm">
            <label>PC<input name="pc" maxlength="80" autocomplete="off" value="${esc(row.pc)}"></label>
            <div class="form-row"><label>QUÉ SE HACE<input name="phase" maxlength="80" autocomplete="off" value="${esc(row.phase)}"></label><label>PRIORIDAD<input name="priority" maxlength="40" autocomplete="off" value="${esc(row.priority)}"></label></div>
            <label>DETALLE<textarea name="action" rows="3" maxlength="400">${esc(row.action)}</textarea></label>
            <button class="primary" type="submit">GUARDAR</button>
        </form>`);
    $('#monthForm').onsubmit = async (event) => {
        event.preventDefault();
        const data = Object.fromEntries([...new FormData(event.target)].map(([key, value]) => [key, value.trim()]));
        const months = [...(state.pcPlan?.months || []).filter((x) => x.month !== month), { month, ...data }].sort((a, b) => a.month.localeCompare(b.month));
        const ok = await withBusy(event.target.querySelector('.primary'), 'GUARDANDO...', () => savePlan({ months }), { success: 'Mes guardado.', error: 'No se pudo guardar.' });
        if (ok) closeModal();
    };
}

export const exportPcs = () => downloadCsv(pcsCsv(state.pcs), `pcs_inercia_${today()}.csv`);
export const exportPlan = () => downloadCsv(planCsv(state.pcs), `plan_de_mejoras_inercia_${today()}.csv`);

export function setupPcs() {
    $('#pcList').addEventListener('click', (event) => {
        const at = (selector) => event.target.closest(selector);
        if (at('[data-load-sheet]')) loadSheet(at('[data-load-sheet]'));
        else if (at('[data-pc]')) openPc(at('[data-pc]').dataset.pc);
    });
    $('#pcPlan').addEventListener('click', (event) => {
        const at = (selector) => event.target.closest(selector);
        if (at('[data-part]')) openUpgrade(at('[data-part]').dataset.part);
        else if (at('[data-edit-month]')) openMonth(at('[data-edit-month]').dataset.editMonth);
        else if (at('[data-plan-settings]')) openPlanSettings();
    });
    // Al guardar se vuelve a dibujar: el mes abierto sigue abierto.
    $('#pcPlan').addEventListener('toggle', (event) => {
        const month = event.target.dataset?.month;
        if (month) openMonths[event.target.open ? 'add' : 'delete'](month);
    }, true);
}
