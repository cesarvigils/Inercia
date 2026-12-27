/*
 * SOLICITUDES: lo que piden los clientes desde MIS RESERVAS (cambiar de
 * fecha/hora o cancelar). Aprobar un cambio abre EDITAR con lo pedido;
 * aprobar una cancelación usa la misma cancelación de ELIMINAR (libera los
 * horarios). Rechazar pide un motivo opcional que el cliente ve en MIS
 * RESERVAS.
 */

import { whatsappUrl } from './calendar-logic.js';
import { currentLabel, replyMessage, requestBlocker, requestTypeLabel, requestedLabel } from './change-request-logic.js';
import { paymentMethodOf, plural, toDate } from './format.js';
import { esc } from './html-safety.js';
import { $, findReservation, fs, hooks, logAction, releaseRigIds, state, today } from './panel.js';
import { deleteReservation } from './reservation-writes.js';
import { closeWithSession, runningNote } from './use-view.js';
import { confirmDialog, toast, toastError, withBusy } from './ui.js';

async function fetchReservation(id) {
    const local = findReservation(id);
    if (local) return local;
    const snapshot = await fs.getDoc(fs.doc(fs.db, 'reservations', id));
    return snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
}

export function renderChangeRequests() {
    const list = state.changeRequests;
    const n = list.length;
    const badge = $('#requestsBadge');
    if (badge) {
        badge.textContent = n;
        badge.hidden = n === 0;
        badge.title = plural(n, 'solicitud pendiente', 'solicitudes pendientes');
    }

    const body = $('#requestsTable');
    if (!body) return;
    if (!n) {
        body.innerHTML = '<tr><td colspan="7" class="empty">No hay solicitudes pendientes.</td></tr>';
        return;
    }

    body.innerHTML = list
        .map((request) => {
            const reservation = findReservation(request.reservationId);
            const created = toDate(request.createdAt) || new Date(0);
            const blocker = reservation ? requestBlocker(request, reservation, today()) : null;
            const approveLabel = request.type === 'cancel' ? 'APROBAR CANCELACIÓN' : 'EDITAR Y APROBAR';
            return `<tr data-request="${esc(request.id)}">
                <td>${esc(created.toLocaleDateString('es-HN'))}<br><small>${esc(created.toLocaleTimeString('es-HN', { hour: 'numeric', minute: '2-digit' }))}</small></td>
                <td>${esc(request.reservationCode || 'N/D')}</td>
                <td>${esc(request.customer?.name || 'Cliente')}<br><small>${esc(request.customer?.phoneNumber || '')}</small></td>
                <td>${esc(currentLabel(request, reservation))}${blocker ? `<br><small class="warn-text">${esc(blocker)}</small>` : ''}</td>
                <td><strong>${esc(requestTypeLabel(request))}</strong><br><small>${esc(requestedLabel(request))}</small></td>
                <td class="request-note">${esc(request.note || '—')}</td>
                <td class="row-actions">
                    ${blocker ? '' : `<button type="button" class="primary" data-request-action="approve">${approveLabel}</button>`}
                    <button type="button" class="danger" data-request-action="reject">${blocker ? 'CERRAR' : 'RECHAZAR'}</button>
                    ${reservation ? '<button type="button" class="ghost" data-request-action="open">VER RESERVA</button>' : ''}
                </td>
            </tr>`;
        })
        .join('');
}

/* Cierra la solicitud y deja el resultado en la reserva (lo ve el cliente). */
async function resolveChangeRequest(request, status, adminNote = '') {
    const batch = fs.writeBatch(fs.db);
    const note = String(adminNote || '').trim().slice(0, 300) || null;
    batch.update(fs.doc(fs.db, 'changeRequests', request.id), {
        status,
        resolvedAt: fs.serverTimestamp(),
        resolvedBy: state.currentUser.uid,
        adminNote: note
    });
    const reservation = await fetchReservation(request.reservationId);
    if (reservation) {
        batch.update(fs.doc(fs.db, 'reservations', request.reservationId), {
            'changeRequest.status': status,
            'changeRequest.adminNote': note,
            // El bot avisa solo si es reciente (y una sola vez).
            'changeRequest.resolvedAt': fs.serverTimestamp()
        });
    }
    await batch.commit();
    const target = {
        type: 'reservation',
        id: request.reservationId,
        label: `${request.reservationCode || request.reservationId} · ${request.customer?.name || 'Cliente'}`
    };
    logAction(
        status === 'approved' ? 'changeApprove' : 'changeReject',
        target,
        `${requestTypeLabel(request)} · ${requestedLabel(request)}${note ? ` · ${note}` : ''}`
    );
}

function replyToast(request, outcome, note = '') {
    const wa = whatsappUrl(request.customer?.phoneNumber, replyMessage(request, outcome, note));
    if (!wa) return;
    document.querySelector('.request-reply')?.remove();
    const box = document.createElement('div');
    box.className = 'request-reply';
    box.setAttribute('role', 'status');
    box.innerHTML = `<span>El bot le avisa por WhatsApp.</span><a href="${esc(wa)}" target="_blank" rel="noopener noreferrer">ESCRIBIRLE YO</a><button type="button" aria-label="Cerrar">×</button>`;
    box.querySelector('button').onclick = () => box.remove();
    box.querySelector('a').addEventListener('click', () => setTimeout(() => box.remove(), 300));
    document.body.append(box);
    setTimeout(() => box.remove(), 20000);
}

async function approveChangeRequest(request, button) {
    let reservation;
    try {
        reservation = await fetchReservation(request.reservationId);
    } catch (error) {
        return toastError(error, 'No se pudo leer la reserva.');
    }
    const blocker = requestBlocker(request, reservation, today());
    if (blocker) return toast(blocker, 'error');

    if (request.type === 'reschedule') {
        hooks.openEditReservation(reservation, {
            prefill: request.requested,
            onSaved: async () => {
                try {
                    await resolveChangeRequest(request, 'approved');
                    toast('Solicitud aprobada. El bot le manda el WhatsApp con la reserva actualizada.', 'ok', 6000);
                } catch (error) {
                    toastError(error, 'La reserva se guardó, pero no se pudo cerrar la solicitud.');
                }
            }
        });
        return;
    }

    const answer = await confirmDialog({
        title: '¿APROBAR CANCELACIÓN?',
        message: `${request.reservationCode || ''} · ${request.customer?.name || 'Cliente'} · ${currentLabel(request, reservation)}. Se cancela y se liberan sus horarios.${runningNote(reservation.id)}${
            paymentMethodOf(reservation) === 'paypal' ? '\nPagó con PayPal: hacé el reembolso en REEMBOLSOS.' : ''
        }`,
        confirmLabel: 'CANCELAR RESERVA',
        danger: true
    });
    if (!answer) return;

    const ok = await withBusy(
        button,
        'CANCELANDO...',
        async () => {
            await closeWithSession(reservation.id, () => deleteReservation(fs, { reservation, rigIds: releaseRigIds(reservation), uid: state.currentUser.uid, mode: 'cancel' }));
            await resolveChangeRequest(request, 'approved');
        },
        { success: `Reserva ${request.reservationCode || ''} cancelada.`, error: 'No se pudo cancelar la reserva.' }
    );
    if (ok) replyToast(request, 'approved');
}

async function rejectChangeRequest(request, button) {
    const reservation = findReservation(request.reservationId);
    const closing = Boolean(reservation && requestBlocker(request, reservation, today()));
    const answer = await confirmDialog({
        title: closing ? '¿CERRAR SOLICITUD?' : '¿RECHAZAR SOLICITUD?',
        message: `${request.reservationCode || ''} · ${request.customer?.name || 'Cliente'} pide: ${requestedLabel(request)}. La reserva queda como está.`,
        confirmLabel: closing ? 'CERRAR' : 'RECHAZAR',
        danger: true,
        reason: true,
        reasonLabel: 'MOTIVO (OPCIONAL, LO VE EL CLIENTE EN MIS RESERVAS)'
    });
    if (!answer) return;
    const ok = await withBusy(button, 'GUARDANDO...', () => resolveChangeRequest(request, 'rejected', answer.reason), {
        success: closing ? 'Solicitud cerrada.' : 'Solicitud rechazada.',
        error: 'No se pudo rechazar la solicitud.'
    });
    if (ok && !closing) replyToast(request, 'rejected', answer.reason);
}

export function setupChangeRequests() {
    $('#requestsTable')?.addEventListener('click', (event) => {
        const button = event.target.closest('[data-request-action]');
        if (!button) return;
        const id = button.closest('tr')?.dataset.request;
        const request = state.changeRequests.find((x) => x.id === id);
        if (!request) return;
        const action = button.dataset.requestAction;
        if (action === 'approve') approveChangeRequest(request, button);
        if (action === 'reject') rejectChangeRequest(request, button);
        if (action === 'open') hooks.openReservation(request.reservationId);
    });
}
