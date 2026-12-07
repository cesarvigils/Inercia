/*
 * ACTIVIDAD: los últimos 200 registros de adminLog (una lectura por
 * registro, solo al abrir la vista o tocar ACTUALIZAR). Los que son de una
 * reserva se abren en el panel lateral, aunque sea de otro año.
 */

import { describeLog, filterLog } from './admin-insights.js';
import { plural, toDate } from './format.js';
import { esc } from './html-safety.js';
import { $, $$, findReservation, fs, hooks, rememberReservations } from './panel.js';
import { toastError } from './ui.js';

let logEntries = null;
let logLoading = false;

export const logLoaded = () => Boolean(logEntries);

export function forgetLog() {
    logEntries = null;
}

export async function loadLog() {
    if (logLoading) return;
    logLoading = true;
    $('#logTable').innerHTML = '<tr><td colspan="3">Cargando...</td></tr>';
    try {
        const snap = await fs.getDocs(fs.query(fs.collection(fs.db, 'adminLog'), fs.orderBy('at', 'desc'), fs.limit(200)));
        logEntries = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderLog();
    } catch (error) {
        console.error('[ACTIVIDAD]', error);
        logEntries = null;
        $('#logCount').textContent = '';
        $('#logTable').innerHTML = `<tr><td colspan="3">${
            error?.code === 'permission-denied'
                ? 'Falta publicar las reglas de Firestore para ver la actividad.'
                : 'No se pudo cargar la actividad.'
        }</td></tr>`;
    } finally {
        logLoading = false;
    }
}

async function openLoggedReservation(id) {
    if (!findReservation(id)) {
        try {
            const snap = await fs.getDoc(fs.doc(fs.db, 'reservations', id));
            if (!snap.exists()) {
                toastError(null, 'Esa reserva ya no existe (se eliminó).');
                return;
            }
            rememberReservations([{ id: snap.id, ...snap.data() }]);
        } catch (error) {
            toastError(error, 'No se pudo leer la reserva.');
            return;
        }
    }
    hooks.openReservation(id);
}

export function renderLog() {
    if (!logEntries) return;
    const rows = filterLog(logEntries, $('#logSearch').value);
    $('#logCount').textContent =
        rows.length === logEntries.length ? plural(logEntries.length, 'REGISTRO', 'REGISTROS') : `${rows.length} DE ${logEntries.length}`;
    $('#logTable').innerHTML = rows.length
        ? rows
              .map((entry) => {
                  const when = toDate(entry.at);
                  // Reservas creadas en el panel se registran con el código (no hay id todavía).
                  const open = entry.targetType === 'reservation' && entry.targetId && !/^ADM-/.test(entry.targetId);
                  return `<tr${open ? ` class="clickable" data-log-reservation="${esc(entry.targetId)}" tabindex="0" title="Abrir la reserva"` : ''}><td>${esc(
                      when ? when.toLocaleString('es-HN', { dateStyle: 'short', timeStyle: 'short' }) : '…'
                  )}</td><td>${esc(entry.adminEmail || entry.adminUid || 'N/D')}</td><td>${esc(describeLog(entry))}</td></tr>`;
              })
              .join('')
        : `<tr><td colspan="3">${logEntries.length ? 'No hay registros que coincidan.' : 'Todavía no hay actividad registrada.'}</td></tr>`;
    $$('[data-log-reservation]').forEach((tr) => {
        const open = () => openLoggedReservation(tr.dataset.logReservation);
        tr.onclick = open;
        tr.onkeydown = (e) => {
            if (e.key === 'Enter') open();
        };
    });
}

export function setupLog() {
    $('#refreshLogBtn').onclick = loadLog;
    $('#logSearch').oninput = renderLog;
}
