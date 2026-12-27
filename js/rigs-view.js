/*
 * RIGS: los simuladores. El precio por hora es el de su tipo
 * (CONFIGURACIÓN), igual para el sitio y el panel.
 */

import { fdate, ftime, money, plural } from './format.js';
import { esc } from './html-safety.js';
import { $, $$, closeModal, fs, hasRig, logAction, modal, state, today } from './panel.js';
import { normalizeRigType } from './reservation-logic.js';
import { readPrices } from './settings-logic.js';
import { confirmDialog, withBusy } from './ui.js';

const STATUS_LABELS = { active: 'DISPONIBLE', maintenance: 'MANTENIMIENTO', disabled: 'DESACTIVADO' };
const statusText = (s) => STATUS_LABELS[s] || 'DISPONIBLE';

const rigTarget = (rig) => ({ type: 'rig', id: rig.id, label: rig.name || rig.id });

/* Reservas activas (pendientes o aprobadas) de hoy en adelante con este rig. */
export const futureBookings = (rig) =>
    state.reservations
        .filter((r) => (r.status === 'pending' || r.status === 'approved') && String(r.date || '') >= today() && hasRig(r, rig))
        .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));

const bookingsWarning = (list) => {
    if (!list.length) return '';
    const first = list
        .slice(0, 3)
        .map((r) => `${fdate(r.date)} ${ftime(r.time)} (${r.customer?.name || r.code || 'cliente'})`)
        .join(', ');
    return `\nTiene ${plural(list.length, 'reserva futura', 'reservas futuras')}: ${first}${list.length > 3 ? '…' : ''}. Esas reservas no se mueven solas: reasignalas desde EDITAR.`;
};

/* El volante de cada tipo, el mismo que ve el cliente en el sitio. */
export const wheelHtml = (rig) => `<img class="wheel" src="/wheel-${normalizeRigType(rig.type) === 'premium' ? 'fanatec' : 'g29'}.svg" alt="" width="54" height="54">`;

export function renderRigs() {
    const prices = readPrices(state.settings);
    const rigs = state.rigs;
    const count = (fn) => rigs.filter(fn).length;
    $('#rigMetrics').innerHTML = [
        ['TOTAL', rigs.length],
        ['DISPONIBLES', count((x) => (x.status || 'active') === 'active')],
        ['MANTENIMIENTO', count((x) => x.status === 'maintenance')],
        ['DESACTIVADOS', count((x) => x.status === 'disabled')]
    ]
        .map((x) => `<div class="metric"><span>${x[0]}</span><strong>${x[1]}</strong></div>`)
        .join('');
    $('#rigList').innerHTML = rigs.length
        ? rigs
              .map((r) => {
                  const type = normalizeRigType(r.type);
                  const upcoming = r.status === 'disabled' ? futureBookings(r).length : 0;
                  return `<div class="rig ${esc(r.status || 'active')}">${wheelHtml(r)}<div class="num">${esc(String(r.order ?? '--').padStart(2, '0'))}</div><div><strong>${esc(r.name)} <span class="status ${esc(r.status)}">${statusText(r.status)}</span></strong><small>${esc(type.toUpperCase())} · ${money(prices[type])}/H${
                      upcoming ? ` · <b class="warn-text">${plural(upcoming, 'RESERVA FUTURA', 'RESERVAS FUTURAS')}</b>` : ''
                  }</small></div><button class="mini" data-edit="${esc(r.id)}" data-admin-only>EDITAR</button></div>`;
              })
              .join('')
        : '<div class="empty-admin">NO HAY RIGS CREADOS</div>';
    $$('[data-edit]').forEach((b) => (b.onclick = () => rigModal(rigs.find((x) => x.id === b.dataset.edit))));
}

export function setupRigs() {
    $('#newRigBtn').onclick = () => rigModal();
}

function rigModal(r) {
    if (state.role !== 'admin') return;
    const prices = readPrices(state.settings);
    modal(
        `<span class="eyebrow">${r ? 'MODIFICAR' : 'NUEVO'} RIG</span><h2>${r ? 'EDITAR' : 'CREAR'} SIMULADOR</h2>
        <form id="rigForm">
            <label>NOMBRE<input id="rn" value="${esc(r?.name || '')}" required></label>
            <div class="form-row">
                <label>ORDEN<input id="ro" type="number" min="1" value="${esc(r?.order ?? '')}" required></label>
                <label>TIPO<select id="rt"><option value="standard">STANDARD</option><option value="premium" ${normalizeRigType(r?.type) === 'premium' ? 'selected' : ''}>PREMIUM</option></select></label>
            </div>
            <p class="settings-description">El precio por hora es el de su tipo (Standard ${money(prices.standard)} · Premium ${money(prices.premium)}) y se cambia en CONFIGURACIÓN, igual para el sitio y el panel.</p>
            <label>ESTADO<select id="rs"><option value="active">DISPONIBLE</option><option value="maintenance" ${r?.status === 'maintenance' ? 'selected' : ''}>MANTENIMIENTO</option><option value="disabled" ${r?.status === 'disabled' ? 'selected' : ''}>DESACTIVADO</option></select></label>
            <button class="primary" type="submit">GUARDAR</button>
            ${r ? '<button type="button" id="delRig" class="danger">ELIMINAR</button>' : ''}
        </form>`
    );
    $('#rn').focus();
    $('#rigForm').onsubmit = async (e) => {
        e.preventDefault();
        const button = e.currentTarget.querySelector('button[type="submit"]');
        const d = {
            name: $('#rn').value.trim(),
            order: +$('#ro').value,
            type: $('#rt').value,
            status: $('#rs').value,
            updatedAt: fs.serverTimestamp()
        };
        // Desactivar con reservas por delante: avisar antes (el calendario las
        // sigue mostrando, pero el sitio ya no ofrece ese rig).
        if (r && d.status === 'disabled' && r.status !== 'disabled') {
            const list = futureBookings(r);
            if (list.length) {
                const answer = await confirmDialog({
                    title: '¿DESACTIVAR ESTE RIG?',
                    message: `${r.name} deja de ofrecerse en el sitio.${bookingsWarning(list)}`,
                    confirmLabel: 'DESACTIVAR IGUAL',
                    danger: true
                });
                if (!answer) return;
            }
        }
        const ok = await withBusy(
            button,
            'GUARDANDO...',
            () =>
                r
                    ? fs.updateDoc(fs.doc(fs.db, 'rigs', r.id), d)
                    : fs.addDoc(fs.collection(fs.db, 'rigs'), { ...d, createdAt: fs.serverTimestamp() }),
            { success: r ? 'Rig actualizado.' : 'Rig creado.', error: 'No se pudo guardar el rig.' }
        );
        if (!ok) return;
        if (r) {
            const changes = [
                r.name !== d.name ? `nombre ${r.name} → ${d.name}` : '',
                Number(r.order) !== d.order ? `orden ${r.order ?? '—'} → ${d.order}` : '',
                normalizeRigType(r.type) !== d.type ? `tipo ${normalizeRigType(r.type)} → ${d.type}` : '',
                (r.status || 'active') !== d.status ? `${statusText(r.status)} → ${statusText(d.status)}` : ''
            ].filter(Boolean);
            logAction('rigUpdate', rigTarget({ ...r, name: d.name }), changes.join(' · ') || 'Sin cambios');
        } else {
            logAction('rigCreate', { type: 'rig', label: d.name }, `${d.type.toUpperCase()} · ${statusText(d.status)}`);
        }
        closeModal();
    };
    $('#delRig')?.addEventListener('click', async (e) => {
        const button = e.currentTarget;
        const answer = await confirmDialog({
            title: '¿ELIMINAR ESTE RIG?',
            message: `${r.name}. Las reservas que ya lo tienen no cambian. Si solo está fuera de servicio, mejor ponelo en MANTENIMIENTO o DESACTIVADO.${bookingsWarning(futureBookings(r))}`,
            confirmLabel: 'ELIMINAR',
            danger: true
        });
        if (!answer) return;
        const ok = await withBusy(button, 'ELIMINANDO...', () => fs.deleteDoc(fs.doc(fs.db, 'rigs', r.id)), {
            success: 'Rig eliminado.',
            error: 'No se pudo eliminar el rig.'
        });
        if (!ok) return;
        logAction('rigDelete', rigTarget(r));
        closeModal();
    });
}
