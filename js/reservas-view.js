/*
 * Vista RESERVAS: calendario (DÍA / SEMANA), resumen del día, búsqueda,
 * lista de PENDIENTES, el panel lateral de una reserva y el formulario de
 * NUEVA RESERVA / EDITAR. La lógica pura vive en calendar-logic.js y
 * reservation-logic.js (con pruebas); acá está lo que toca el DOM.
 */

import { getDownloadURL, getStorage, ref } from 'firebase/storage';

import { bulkApprovable, reservationsCsv } from './admin-insights.js';
import {
    bookingLook,
    addDays,
    calendarHourRange,
    calendarRowTimes,
    cellPart,
    dayHours,
    daySummary,
    isCalendarReservation,
    isRowClosed,
    lockdownInRow,
    reservationWindow,
    reservationsInCell,
    searchReservations,
    weekDates,
    weekOccupancy
} from './calendar-logic.js';
import { isMarkedPaid, owesPayment, paidBadge, stillOwed } from './cash-logic.js';
import { requestedLabel } from './change-request-logic.js';
import { netTotal, refundInfo } from './refund-logic.js';
import { sessionOf, timeOf } from './use-logic.js';
import { closeWithSession, reservationClock, runningNote, useOfReservation } from './use-view.js';
import { PAYMENT_LABELS, isLocalPayment, paymentLabel } from './sales-logic.js';
import { dayName, fdate, ftime, minutesToTime, money, paymentMethodOf, plural, statusLabel, toDate } from './format.js';
import { esc, safeUrl } from './html-safety.js';
import { membershipState } from './membership-admin.js';
import { freeHoursUsed, monthOf, perksFor } from './membership-perks.js';
import {
    $,
    $$,
    activeRigs,
    auth,
    closeModal,
    contactLinksHtml,
    downloadCsv,
    drawer,
    findReservation,
    fs,
    hasRig,
    hooks,
    logAction,
    modal,
    readPref,
    releaseRigIds,
    rememberReservations,
    reservationRigs,
    reservationTarget,
    state,
    today,
    writePref
} from './panel.js';
import { normalizedPromotions } from './promos-view.js';
import {
    canEditReservation,
    currentPaymentMethod,
    dealLabel,
    displayRigName,
    hm,
    hourRangeLabel,
    normalizeRigType,
    paymentOptionsFor,
    planCustomerUpdate,
    quoteReservation,
    takenRigIds
} from './reservation-logic.js';
import { approvalUpdate, createManualReservation, deleteReservation, saveReservationEdit } from './reservation-writes.js';
import { readHours, readPrices, openHoursCount } from './settings-logic.js';
import { cachedMembership, loadMembershipDocs, loadUserDirectory, rememberMembership, searchUsers } from './user-directory.js';
import { calendarStatus, canMarkNoShow, hasArrived, setNoShow } from './user-reputation.js';
import { whatsappChips } from './bot-panel-logic.js';
import { confirmDialog, toast, toastError, withBusy } from './ui.js';

const storage = getStorage(auth.app);

export let calendarMode = readPref('admin:calendarMode', 'day') === 'week' ? 'week' : 'day';

/* ---------------- filas y opciones del calendario ---------------- */

const currentHours = () => readHours(state.settings);

function rowTimes(dates) {
    const visible = state.reservations.filter((r) => dates.includes(r.date) && isCalendarReservation(r));
    return calendarRowTimes(calendarHourRange(currentHours(), visible));
}

const maxDuration = () => Math.max(1, Math.min(24, Number(state.settings?.maxDurationHours) || 8));

const timeOptionsHtml = (selected) => {
    const times = calendarRowTimes(calendarHourRange(currentHours(), []));
    if (selected && !times.includes(selected)) times.push(selected);
    return times
        .sort()
        .map((value) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${ftime(value)}</option>`)
        .join('');
};

/*
 * DURACIÓN de 1 hasta el máximo del sitio (CONFIGURACIÓN, 8 por defecto).
 * Antes eran 1 a 4: EDITAR una reserva de 5 horas o más la dejaba en 1 sin
 * avisar, porque el select no tenía su valor.
 */
const durationOptionsHtml = (selected = 1) => {
    const max = Math.max(maxDuration(), Number(selected) || 1);
    return Array.from({ length: max }, (_, i) => i + 1)
        .map((h) => `<option value="${h}" ${Number(selected) === h ? 'selected' : ''}>${h} HORA${h > 1 ? 'S' : ''}</option>`)
        .join('');
};

const rigOptionsHtml = (rigs, name, checkedIds) =>
    rigs
        .map(
            (rig) => `<label class="admin-rig-option">
                <input type="checkbox" name="${name}" value="${esc(rig.id)}" ${checkedIds.has(rig.id) ? 'checked' : ''}>
                <span>${esc(displayRigName(rig))}${rig.status === 'disabled' ? ' <small>(DESACTIVADO)</small>' : ''}</span>
                <small class="taken-label">OCUPADO</small>
            </label>`
        )
        .join('');

/* ---------------- calendario ---------------- */

export function setupCalendar() {
    $('#calendarDate').value = today();
    $('#calendarDate').onchange = renderCalendar;
    $('#prevDay').onclick = () => shiftCalendar(-1);
    $('#nextDay').onclick = () => shiftCalendar(1);
    $('#todayBtn').onclick = () => {
        $('#calendarDate').value = today();
        renderCalendar();
    };
    $$('[data-cal-mode]').forEach((b) => {
        b.onclick = () => setCalendarMode(b.dataset.calMode);
        b.classList.toggle('active', b.dataset.calMode === calendarMode);
    });
    $('#newReservationBtn').onclick = () =>
        openNewReservation({ date: calendarMode === 'day' ? $('#calendarDate').value || today() : today() });
    $('#approveAllBtn').onclick = approveAll;
    $('#exportReservationsBtn').onclick = openExport;
    setupSearch();
}

export function shiftCalendar(n) {
    const step = calendarMode === 'week' ? 7 : 1;
    $('#calendarDate').value = addDays($('#calendarDate').value || today(), n * step);
    renderCalendar();
}

export function setCalendarMode(mode) {
    calendarMode = mode;
    writePref('admin:calendarMode', mode);
    $$('[data-cal-mode]').forEach((b) => b.classList.toggle('active', b.dataset.calMode === mode));
    renderCalendar();
}

export const calendarStart = () => {
    const date = $('#calendarDate').value || today();
    return calendarMode === 'week' ? weekDates(date)[0] : date;
};

export function renderCalendar() {
    const el = $('#reservationCalendar');
    if (!state.reservationsLoaded) {
        el.innerHTML = '<div class="calendar-loading">CARGANDO RESERVAS...</div>';
        return;
    }
    const date = $('#calendarDate').value || today();
    const loading = hooks.ensureYearArchive({ ifNeeded: true });
    if (loading && calendarStart() < state.liveStart) {
        el.innerHTML = '<div class="calendar-loading">CARGANDO MESES ANTERIORES...</div>';
        return;
    }
    $('#todayBtn').classList.toggle('active', calendarMode === 'day' ? date === today() : weekDates(date).includes(today()));
    if (calendarMode === 'week') renderWeek(date);
    else renderDay(date);
}

/*
 * Vista DÍA. Cada reserva ocupa todas las filas de su duración, las celdas
 * vacías crean una reserva con ese simulador y hora, y si dos reservas caen
 * en la misma celda se muestran las dos en rojo. Un rig DESACTIVADO aparece
 * igual si tiene reservas ese día (antes desaparecían del calendario).
 */
function renderDay(date) {
    const el = $('#reservationCalendar');
    const list = state.reservations.filter((r) => r.date === date);
    const disabledWithBookings = state.rigs
        .filter((rig) => rig.status === 'disabled' && list.some((r) => isCalendarReservation(r) && hasRig(r, rig)))
        .map((rig) => rig.id);
    const rigs = activeRigs({ includeIds: disabledWithBookings });
    const hours = currentHours();
    // Las Premium van en otro tono, separadas de las Standard.
    const firstPremium = rigs.find((rig) => normalizeRigType(rig.type) === 'premium');
    const column = (rig) => (normalizeRigType(rig.type) !== 'premium' ? '' : rig === firstPremium && rig !== rigs[0] ? ' premium first-premium' : ' premium');

    renderDaySummary(date, activeRigs().length, dayHours(hours, date));
    renderDayList(date, list, hours);

    el.classList.remove('week');
    el.style.setProperty('--rig-count', Math.max(rigs.length, 1));

    let h = `<div class="cal-head"><div class="cell">HORA</div>${rigs
        .map(
            (r) =>
                `<div class="cell${column(r)}${r.status === 'disabled' ? ' rig-off' : ''}"${r.status === 'disabled' ? ' title="Rig desactivado: sus reservas siguen acá hasta que las muevas"' : ''}>${esc(displayRigName(r))}${r.status === 'disabled' ? '<small>DESACTIVADO</small>' : ''}</div>`
        )
        .join('')}</div>`;

    for (const t of rowTimes([date])) {
        const closed = isRowClosed(hours, date, t);
        const lock = lockdownInRow(state.lockdowns, date, t);
        const rowClass = ['cal-row', closed ? 'closed' : '', lock ? 'locked' : ''].filter(Boolean).join(' ');
        const timeCell = `<div class="cell time">${hourRangeLabel(t)}${
            lock ? `<small class="lock-tag" title="${esc(lock.reason || 'Bloqueado')}">BLOQUEADO</small>` : ''
        }</div>`;

        h += `<div class="${rowClass}">${timeCell}${rigs
            .map((rig) => {
                const inCell = reservationsInCell(list, rig, t, hasRig);
                if (!inCell.length) {
                    if (rig.status === 'disabled') return `<div class="cell rig-off${column(rig)}"></div>`;
                    const label = `Nueva reserva: ${displayRigName(rig)} · ${hourRangeLabel(t)}`;
                    return `<div class="cell${column(rig)}"><button class="slot" data-slot-rig="${esc(rig.id)}" data-slot-time="${t}" title="${esc(label)}" aria-label="${esc(label)}">+</button></div>`;
                }
                const clash = inCell.length > 1;
                return `<div class="cell has-booking${column(rig)}${clash ? ' clash' : ''}"${
                    clash ? ' title="Hay más de una reserva en este simulador y horario"' : ''
                }>${inCell.map((r) => bookingHtml(r, t, clash)).join('')}</div>`;
            })
            .join('')}</div>`;
    }
    el.innerHTML = h;
    $$('[data-r]').forEach((b) => (b.onclick = () => openReservation(b.dataset.r)));
    $$('[data-slot-rig]').forEach(
        (b) => (b.onclick = () => openNewReservation({ date, time: b.dataset.slotTime, rigId: b.dataset.slotRig }))
    );
}

/*
 * La lista del día para el teléfono (el CSS muestra esta o el calendario).
 * Las pendientes traen APROBAR ahí mismo, menos las de transferencia: hay
 * que ver el comprobante.
 */
function renderDayList(date, all, hours) {
    const el = $('#dayList');
    const list = all.filter(isCalendarReservation).sort((a, b) => String(a.time).localeCompare(String(b.time)));
    const locks = (state.lockdowns || []).filter((l) => l.active !== false && l.date === date);
    const notes = [
        dayHours(hours, date) ? '' : 'CERRADO EN EL SITIO',
        ...locks.map((l) => `BLOQUEADO ${ftime(l.start)} – ${ftime(l.end)}${l.reason ? ` · ${l.reason}` : ''}`)
    ].filter(Boolean);

    el.innerHTML = `${notes.map((n) => `<p class="day-note">${esc(n)}</p>`).join('')}${
        list.length
            ? list
                  .map((r) => {
                      const badge = paidBadge(r, today());
                      const [, end] = reservationWindow(r);
                      return `<article class="day-item look-${lookOf(r).look}">
                        <button type="button" class="day-open" data-list-open="${esc(r.id)}">
                            <span class="day-time">${esc(ftime(r.time))}<small>a ${esc(ftime(minutesToTime(end)))}</small>${reservationClock(r.id)?.html || ''}</span>
                            <span class="day-who"><strong>${esc(r.customer?.name || 'Sin nombre')}</strong><small>${esc(rigNames(r))}</small>
                            <small>${esc(lookOf(r).look === 'done' ? 'TERMINADA' : statusLabel(r))} · ${money(netTotal(r))} · ${esc(paymentLabel(r.paid?.method || r.payment))}${badge ? ` · <b class="${badge === 'PAGADA' ? 'is-paid' : 'is-due'}">${badge}</b>` : ''}${hasArrived(r) ? ' · <b class="is-paid">LLEGÓ</b>' : ''}</small></span>
                        </button>
                        ${r.status === 'pending' ? `<div class="day-actions">${paymentMethodOf(r) === 'transferencia' ? `<button type="button" class="primary" data-list-open="${esc(r.id)}">VER COMPROBANTE</button>` : `<button type="button" class="primary" data-list-approve="${esc(r.id)}">APROBAR</button>`}</div>` : ''}
                    </article>`;
                  })
                  .join('')
            : '<p class="day-empty">No hay reservas este día.</p>'
    }`;
    $$('[data-list-open]').forEach((b) => (b.onclick = () => openReservation(b.dataset.listOpen)));
    $$('[data-list-approve]').forEach((b) => (b.onclick = () => approve(findReservation(b.dataset.listApprove), b, { keepDrawer: true })));
}

const lookOf = (r) => bookingLook(r, { today: today(), now: hm(timeOf(new Date())), use: sessionOf(state.sessions, r.id) });
const LOOKS = { due: 'FALTA PAGO', paid: 'PAGADA', done: 'TERMINADA' };
const lookLabel = (r, { look, owes }) => (look === 'done' && owes ? 'TERMINÓ SIN PAGAR' : LOOKS[look] || statusLabel(r));

/* Para volver a pintar solo cuando una reserva de hoy termina o cambia su contador. */
let lastLooks = '';
export function refreshLooks() {
    const looks = state.reservations.filter((r) => r.date === today()).map((r) => r.id + lookOf(r).look + (reservationClock(r.id)?.until || '')).join();
    if (looks === lastLooks) return;
    lastLooks = looks;
    renderCalendar();
}

function bookingHtml(r, t, clash) {
    const part = cellPart(r, t);
    const now = lookOf(r);
    const name = r.customer?.name || 'Sin nombre';
    const title = `${name} · ${r.code || r.id} · ${ftime(r.time)} · ${r.duration || 1} H · ${lookLabel(r, now)}`;
    const label =
        part === 'start' || part === 'single' || clash
            ? `<strong>${esc(name)}</strong><small>${esc(r.code || '')}${Number(r.duration) > 1 ? ` · ${esc(r.duration)} H` : ''}</small>${now.look === 'done' && now.owes ? '<em>SIN PAGAR</em>' : ''}${hasArrived(r) && now.look !== 'done' ? '<em class="arrived">LLEGÓ</em>' : ''}${reservationClock(r.id)?.html || ''}`
            : '';
    return `<button class="booking ${now.look}${now.owes ? ' owes' : ''} ${part}" data-r="${esc(r.id)}" title="${esc(title)}">${label}</button>`;
}

function renderDaySummary(date, rigCount, open) {
    const s = daySummary(state.reservations, date, rigCount, openHoursCount(open));
    const pendingAll = pendingFromToday().length;
    $('#daySummary').innerHTML = `
        <div class="metric"><span>${esc(dayName(date))} ${esc(fdate(date))}</span><strong>${s.total}</strong><small>${
            open ? `ABIERTO ${esc(ftime(open[0]))} – ${esc(ftime(open[1]))}` : 'CERRADO EN EL SITIO'
        }</small></div>
        ${pendingMetric(s.pending, `${money(s.pendingIncome)} POR CONFIRMAR`, pendingAll)}
        <div class="metric"><span>APROBADAS</span><strong>${s.approved}</strong><small>${money(s.income)}</small></div>
        <div class="metric"><span>OCUPACIÓN</span><strong>${s.occupancy}%</strong><small>DE LAS HORAS ABIERTAS</small></div>`;
    $('#pendingMetric')?.addEventListener('click', openPendingList);
}

/*
 * El cuadro PENDIENTES abre la lista de todas las pendientes de hoy en
 * adelante, para aprobarlas sin abrir una por una.
 */
function pendingMetric(count, detail, pendingAll) {
    const hint = pendingAll ? `VER LAS ${pendingAll} →` : 'NINGUNA DE HOY EN ADELANTE';
    return `<button type="button" id="pendingMetric" class="metric metric-button" ${pendingAll ? '' : 'disabled'} title="Lista de todas las pendientes de hoy en adelante">
        <span>PENDIENTES</span><strong class="${count ? 'warn' : ''}">${count}</strong><small>${detail}</small><em>${hint}</em>
    </button>`;
}

/*
 * Vista SEMANA: cuántos simuladores hay ocupados por día y hora (más
 * naranja = más lleno; el punto indica pendientes). Tocar un día abre su
 * vista DÍA.
 */
function renderWeek(date) {
    const el = $('#reservationCalendar');
    const rigs = activeRigs();
    const hours = currentHours();
    const dates = weekDates(date);
    const times = rowTimes(dates);
    const grid = weekOccupancy(state.reservations, dates, times, rigs, hasRig);

    renderWeekSummary(dates, rigs.length, hours);
    $('#dayList').innerHTML = '';

    el.classList.add('week');
    el.style.setProperty('--rig-count', 7);

    let h = `<div class="cal-head"><div class="cell">HORA</div>${dates
        .map(
            (d) =>
                `<div class="cell"><button class="week-day${d === today() ? ' today' : ''}${d === date ? ' selected' : ''}" data-day="${d}">${esc(dayName(d).slice(0, 3))} ${esc(fdate(d).slice(0, 5))}</button></div>`
        )
        .join('')}</div>`;

    times.forEach((t, row) => {
        h += `<div class="cal-row"><div class="cell time">${hourRangeLabel(t)}</div>${dates
            .map((d, col) => {
                const { busy, pending } = grid[col][row];
                const closed = isRowClosed(hours, d, t);
                const lock = lockdownInRow(state.lockdowns, d, t);
                const ratio = rigs.length ? busy / rigs.length : 0;
                const title = `${dayName(d)} ${fdate(d)} · ${hourRangeLabel(t)}: ${busy} de ${rigs.length} ocupados${lock ? ' · BLOQUEADO' : ''}`;
                return `<div class="cell week-cell${closed ? ' closed' : ''}${lock ? ' locked' : ''}" style="--fill:${ratio.toFixed(2)}"><button data-day="${d}" title="${esc(title)}">${
                    busy ? `${busy}/${rigs.length}` : ''
                }${pending ? '<i class="dot pending"></i>' : ''}</button></div>`;
            })
            .join('')}</div>`;
    });
    el.innerHTML = h;
    $$('[data-day]').forEach(
        (b) =>
            (b.onclick = () => {
                $('#calendarDate').value = b.dataset.day;
                setCalendarMode('day');
            })
    );
}

function renderWeekSummary(dates, rigCount, hours) {
    const totals = dates.map((d) => daySummary(state.reservations, d, rigCount, openHoursCount(dayHours(hours, d))));
    const sum = (k) => totals.reduce((a, b) => a + b[k], 0);
    const openDays = totals.filter((_, i) => dayHours(hours, dates[i]));
    const occupancy = openDays.length ? Math.round(openDays.reduce((a, b) => a + b.occupancy, 0) / openDays.length) : 0;
    $('#daySummary').innerHTML = `
        <div class="metric"><span>SEMANA ${esc(fdate(dates[0]).slice(0, 5))} – ${esc(fdate(dates[6]).slice(0, 5))}</span><strong>${sum('total')}</strong><small>RESERVAS</small></div>
        ${pendingMetric(sum('pending'), `${money(sum('pendingIncome'))} POR CONFIRMAR`, pendingFromToday().length)}
        <div class="metric"><span>APROBADAS</span><strong>${sum('approved')}</strong><small>${money(sum('income'))}</small></div>
        <div class="metric"><span>OCUPACIÓN PROMEDIO</span><strong>${occupancy}%</strong><small>DÍAS ABIERTOS</small></div>`;
    $('#pendingMetric')?.addEventListener('click', openPendingList);
}

/* ---------------- pendientes ---------------- */

export const pendingFromToday = () =>
    state.reservations
        .filter((r) => r.status === 'pending' && String(r.date || '') >= today())
        .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));

const approvableNow = () => bulkApprovable(pendingFromToday());

export function renderApproveAll() {
    const n = approvableNow().length;
    const button = $('#approveAllBtn');
    button.hidden = n === 0;
    button.textContent = `APROBAR PENDIENTES (${n})`;
    button.title = 'Aprueba las pendientes de hoy en adelante, menos las de transferencia.';
}

const approvalFor = () => approvalUpdate({ uid: state.currentUser.uid, email: state.currentUser.email || null, serverTimestamp: fs.serverTimestamp });

async function approveAll(e) {
    const button = e.currentTarget;
    const list = approvableNow();
    if (!list.length) return;
    const transfers = pendingFromToday().length - list.length;
    const answer = await confirmDialog({
        title: `¿APROBAR ${list.length}?`,
        message: [
            `Se ${list.length === 1 ? 'aprueba 1 reserva pendiente' : `aprueban ${list.length} reservas pendientes`} (efectivo, tarjeta y PayPal).`,
            transfers === 1 ? 'Queda 1 de transferencia para revisar el comprobante.' : '',
            transfers > 1 ? `Quedan ${transfers} de transferencia para revisar el comprobante.` : ''
        ]
            .filter(Boolean)
            .join(' '),
        confirmLabel: 'APROBAR TODAS'
    });
    if (!answer) return;
    const ok = await withBusy(
        button,
        'APROBANDO...',
        async () => {
            // Un lote de Firestore admite 500 escrituras.
            for (let i = 0; i < list.length; i += 400) {
                const batch = fs.writeBatch(fs.db);
                for (const r of list.slice(i, i + 400)) batch.update(fs.doc(fs.db, 'reservations', r.id), approvalFor());
                await batch.commit();
            }
        },
        {
            success: `${plural(list.length, 'reserva aprobada', 'reservas aprobadas')}.`,
            error: 'No se pudieron aprobar las reservas.'
        }
    );
    if (ok) {
        logAction(
            'approveAll',
            { type: 'reservation', label: plural(list.length, 'reserva', 'reservas') },
            list.map((r) => r.code || r.id).join(', ')
        );
    }
}

/*
 * Lista de PENDIENTES en el panel lateral: cada una con su comprobante (si
 * es transferencia) y APROBAR / RECHAZAR ahí mismo. Se actualiza sola
 * mientras está abierta.
 */
export function openPendingList() {
    drawer.reservationId = null;
    drawer.open('pending');
    renderPendingList();
}

export function renderPendingList() {
    if (drawer.mode !== 'pending' || !drawer.isOpen()) return;
    const list = pendingFromToday();
    $('#reservationDetail').innerHTML = `
        <span class="eyebrow">POR CONFIRMAR</span>
        <h2>PENDIENTES (${list.length})</h2>
        <p class="settings-description">De hoy en adelante, la más próxima primero. Las de transferencia traen el comprobante.</p>
        <div class="pending-list">${
            list.length
                ? list
                      .map((r) => {
                          const method = paymentMethodOf(r);
                          return `<article class="pending-item" data-pending="${esc(r.id)}">
                            <div class="pending-main">
                                <strong>${esc(r.customer?.name || 'Sin nombre')}</strong>
                                <span>${esc(dayName(r.date).slice(0, 3))} ${esc(fdate(r.date))} · ${esc(ftime(r.time))} · ${esc(r.duration || 1)} H</span>
                                <small>${esc(r.code || '')} · ${esc(reservationRigs(r).length || 1)} SIM · ${esc(paymentLabel(r.payment))} · ${money(r.pricing?.total ?? r.total)}</small>
                                ${method === 'transferencia' ? '<button type="button" class="link-btn" data-pending-action="proof">VER COMPROBANTE</button><div class="pending-proof" hidden></div>' : ''}
                            </div>
                            <div class="pending-actions">
                                <button type="button" class="primary" data-pending-action="approve">APROBAR</button>
                                <button type="button" class="danger" data-pending-action="reject">RECHAZAR</button>
                                <button type="button" class="ghost" data-pending-action="open">DETALLE</button>
                            </div>
                        </article>`;
                      })
                      .join('')
                : '<p class="history-summary">No hay pendientes de hoy en adelante.</p>'
        }</div>`;

    $('#reservationDetail .pending-list').onclick = async (event) => {
        const button = event.target.closest('[data-pending-action]');
        if (!button) return;
        const item = button.closest('[data-pending]');
        const r = findReservation(item.dataset.pending);
        if (!r) return;
        const action = button.dataset.pendingAction;
        if (action === 'approve') approve(r, button, { keepDrawer: true });
        if (action === 'reject') reject(r, button, { keepDrawer: true });
        if (action === 'open') openReservation(r.id);
        if (action === 'proof') {
            const box = item.querySelector('.pending-proof');
            box.hidden = !box.hidden;
            if (!box.hidden && !box.dataset.loaded) {
                box.textContent = 'CARGANDO...';
                box.innerHTML = await receiptHtml(r);
                box.dataset.loaded = '1';
            }
        }
    };
}

/* ---------------- exportar ---------------- */

function openExport() {
    const t = today();
    modal(`
        <span class="eyebrow">RESERVAS</span>
        <h2>EXPORTAR</h2>
        <form id="exportForm">
            <div class="form-row">
                <label>DESDE<input id="exFrom" type="date" value="${esc(t.slice(0, 8))}01" required></label>
                <label>HASTA<input id="exTo" type="date" value="${esc(t)}" required></label>
            </div>
            <p class="settings-description">Un CSV para Excel con todas las reservas del rango (todos los estados): cliente, simuladores, pago, oferta, descuento y total. Hasta un año por archivo.</p>
            <button class="primary" type="submit">DESCARGAR CSV</button>
        </form>
    `);
    $('#exportForm').onsubmit = async (ev) => {
        ev.preventDefault();
        const from = $('#exFrom').value;
        const to = $('#exTo').value;
        if (!from || !to) return toast('Elegí las dos fechas.', 'error');
        if (to < from) return toast('La fecha final es anterior a la inicial.', 'error');
        if (addDays(from, 366) < to) return toast('El rango puede ser de hasta un año.', 'error');
        let list = [];
        const ok = await withBusy(
            $('#exportForm button[type="submit"]'),
            'LEYENDO...',
            async () => {
                const snap = await fs.getDocs(
                    fs.query(fs.collection(fs.db, 'reservations'), fs.where('date', '>=', from), fs.where('date', '<=', to))
                );
                list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
            },
            { error: 'No se pudieron leer las reservas.' }
        );
        if (!ok) return;
        if (!list.length) return toast('No hay reservas en ese rango.', 'error');
        downloadCsv(reservationsCsv(list), `reservas_inercia_${from}_a_${to}.csv`);
        toast(`${plural(list.length, 'reserva exportada', 'reservas exportadas')}.`);
        closeModal();
    };
}

/* ---------------- búsqueda ---------------- */

let searchMatches = [];
let olderMatches = [];
let olderFor = '';
let olderLoading = false;

const searchInput = () => $('#resSearch');
const searchResults = () => $('#resSearchResults');
export const searchText = () => searchInput()?.value.trim() || '';

function setupSearch() {
    const input = searchInput();
    input.oninput = () => {
        olderMatches = [];
        olderFor = '';
        renderSearch();
    };
    input.onfocus = renderSearch;
    input.onkeydown = (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            pickSearch(searchMatches[0] || olderMatches[0]);
        }
    };
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.res-search')) searchResults().hidden = true;
    });
}

export function hideSearch() {
    searchResults().hidden = true;
}

const hitHtml = (r, i, kind) => `<button type="button" class="search-hit" data-hit="${kind}:${i}">
    <i class="dot ${esc(calendarStatus(r))}"></i>
    <span><strong>${esc(r.customer?.name || 'Sin nombre')}</strong><small>${esc(r.code || r.id)} · ${esc(fdate(r.date))} ${esc(ftime(r.time))} · ${esc(statusLabel(r))}</small></span>
</button>`;

export function renderSearch() {
    const text = searchText();
    const box = searchResults();
    if (text.length < 2) {
        searchMatches = [];
        box.hidden = true;
        return;
    }
    hooks.ensureYearArchive({ ifNeeded: true });
    searchMatches = searchReservations(state.reservations, text, { today: today() });
    const older = olderFor === text ? olderMatches : [];
    const parts = [];
    if (searchMatches.length) parts.push(searchMatches.map((r, i) => hitHtml(r, i, 'now')).join(''));
    else parts.push('<div class="search-empty">Sin resultados este año.</div>');
    if (older.length) parts.push(`<div class="search-sep">AÑOS ANTERIORES</div>${older.map((r, i) => hitHtml(r, i, 'old')).join('')}`);
    else if (olderFor === text && !olderLoading) parts.push('<div class="search-empty">Tampoco en años anteriores.</div>');
    if (olderFor !== text || olderLoading) {
        parts.push(
            `<button type="button" class="search-more" id="searchOlder" ${olderLoading ? 'disabled' : ''}>${
                olderLoading ? 'BUSCANDO...' : 'BUSCAR EN AÑOS ANTERIORES'
            }</button>`
        );
    }
    box.hidden = false;
    box.innerHTML = parts.join('');
    $$('[data-hit]').forEach((b) => {
        b.onclick = () => {
            const [kind, i] = b.dataset.hit.split(':');
            pickSearch((kind === 'old' ? olderMatches : searchMatches)[Number(i)]);
        };
    });
    $('#searchOlder')?.addEventListener('click', searchOlderYears);
}

/*
 * Años anteriores: no están en memoria, así que se consulta Firestore solo
 * al tocar el botón. Por código exacto, por correo exacto, por el inicio
 * del nombre y por las cuentas registradas que coinciden (nombre, correo o
 * teléfono).
 */
async function searchOlderYears() {
    const text = searchText();
    if (text.length < 2 || olderLoading) return;
    olderLoading = true;
    olderFor = text;
    renderSearch();
    const yearStart = `${today().slice(0, 4)}-01-01`;
    const reservationsRef = fs.collection(fs.db, 'reservations');
    const queries = [fs.getDocs(fs.query(reservationsRef, fs.where('code', '==', text.toUpperCase())))];
    if (text.includes('@')) queries.push(fs.getDocs(fs.query(reservationsRef, fs.where('customer.email', '==', text.toLowerCase()))));
    const titled = text.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());
    if (/[a-záéíóúñ]/i.test(text)) {
        queries.push(
            fs.getDocs(fs.query(reservationsRef, fs.where('customer.name', '>=', titled), fs.where('customer.name', '<=', `${titled}`)))
        );
    }
    try {
        await loadUserDirectory(fs).catch(() => []);
        const uids = searchUsers(text, { limit: 10 }).map((u) => u.id);
        if (uids.length) queries.push(fs.getDocs(fs.query(reservationsRef, fs.where('uid', 'in', uids))));
        const snaps = await Promise.all(queries);
        const found = new Map();
        for (const snap of snaps) for (const d of snap.docs) found.set(d.id, { id: d.id, ...d.data() });
        olderMatches = [...found.values()]
            .filter((r) => String(r.date || '') < yearStart)
            .sort((a, b) => String(b.date).localeCompare(String(a.date)))
            .slice(0, 10);
        rememberReservations(olderMatches);
    } catch (error) {
        olderMatches = [];
        toastError(error, 'No se pudo buscar en años anteriores.');
    } finally {
        olderLoading = false;
        if (searchText() === text) renderSearch();
    }
}

function pickSearch(r) {
    if (!r) return;
    searchResults().hidden = true;
    searchInput().value = '';
    searchInput().blur();
    $('#calendarDate').value = r.date;
    if (calendarMode !== 'day') setCalendarMode('day');
    else renderCalendar();
    openReservation(r.id);
}

/* ---------------- detalle de una reserva ---------------- */

async function receipt(r) {
    const path = r.paymentProof?.path || r.proofPath || null;
    if (path) {
        try {
            return await getDownloadURL(ref(storage, path));
        } catch (error) {
            console.error('[ADMIN] No se pudo cargar el comprobante:', path, error);
            return '';
        }
    }
    // Reservas viejas.
    return r.payment?.receiptUrl || r.payment?.proofUrl || r.confirmation?.receiptUrl || r.receiptUrl || '';
}

async function receiptHtml(r) {
    const url = safeUrl(await receipt(r));
    if (!url) return 'SIN COMPROBANTE ADJUNTO';
    return `${r.paymentProof?.contentType?.startsWith('image/') ? `<img src="${esc(url)}" alt="Comprobante de pago">` : ''}<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">VER COMPROBANTE COMPLETO</a>`;
}

// Qué le mandó el bot de WhatsApp al cliente (pasá el mouse para ver el detalle).
function whatsappChipsHtml(r) {
    const chips = whatsappChips(r);
    const icon = (s) => (s === 'sent' ? '✓' : s === 'failed' ? '✕' : '…');
    return `<div class="wa-status">
        <span>WHATSAPP AL CLIENTE</span>
        <div class="wa-chips">${
            chips.length
                ? chips.map((chip) => `<b class="wa-chip ${esc(chip.state)}" title="${esc(chip.title)}">${icon(chip.state)} ${esc(chip.label)}</b>`).join('')
                : '<em>Todavía no se le mandó nada.</em>'
        }</div>
        ${chips.some((chip) => chip.state === 'failed') ? '<small>Para reintentar: tocá el punto de BOT en el menú, sección MENSAJES FALLIDOS.</small>' : ''}
    </div>`;
}

function noShowButton(r) {
    if (r.noShow === true) return '<button id="noShowBtn" class="ghost">QUITAR NO-SHOW</button>';
    if (r.status !== 'approved') return '';
    return canMarkNoShow(r)
        ? '<button id="noShowBtn" class="danger">MARCAR NO-SHOW</button>'
        : hasArrived(r)
        ? ''
        : '<button class="danger" disabled title="Se puede marcar cuando empiece la reserva">MARCAR NO-SHOW</button>';
}

// Marca PAGADA (js/cash-logic.js): solo en las que se cobran en el local.
function paidButton(r) {
    // Con un reembolso registrado, quitar el pago dejaría la cuenta mal.
    if (isMarkedPaid(r) && r.payment?.refundedHNL > 0) return '';
    if (isMarkedPaid(r)) return '<button id="unpaidBtn" class="ghost">QUITAR PAGO</button>';
    return owesPayment(r) || (r.status === 'approved' && r.noShow === true && isLocalPayment(r))
        ? '<button id="paidBtn" class="primary">MARCAR PAGADA</button>'
        : '';
}

function paidText(r) {
    if (!isMarkedPaid(r)) return paidBadge(r, today()) || '';
    const missing = stillOwed(r);
    return `PAGADA ${money(r.paid.amount)} · ${paymentLabel(r.paid.method)}${missing ? ` · FALTAN ${money(missing)}` : ''}`;
}

const rigNames = (r) =>
    reservationRigs(r)
        .map((x) => (typeof x === 'string' ? x : x.name || `${x.type || 'Rig'} ${x.order ?? x.number ?? ''}`))
        .join(', ') || 'N/D';

/*
 * Orden del panel: quién y cuándo, lo que hay que decidir (APROBAR,
 * RECHAZAR, EDITAR, NO-SHOW) arriba, después contacto y comprobante, y
 * ELIMINAR solo al final, separado.
 */
export async function openReservation(id) {
    const r = findReservation(id);
    if (!r) {
        console.error('[ADMIN] Reserva no encontrada:', id);
        toast('No se encontró la reserva.', 'error');
        return;
    }
    drawer.reservationId = id;

    const c = r.customer || {};
    const phone = c.phone || c.phoneNumber;
    const [, endMinutes] = r.time ? reservationWindow(r) : [0, 0];
    const rejectionReason = r.confirmation?.rejectionReason;
    const message = r.code
        ? `Hola ${c.name || ''}, te escribimos de Simuladores Inercia sobre tu reserva ${r.code} del ${fdate(r.date)} a las ${ftime(r.time)}.`.replace(/\s+/g, ' ')
        : '';
    const use = useOfReservation(r);
    const refund = refundInfo(r);
    const refundButton = state.role === 'admin' && refund?.refundable ? '<button id="refundBtn" class="ghost">REEMBOLSAR</button>' : '';
    const actions = canEditReservation(r.status)
        ? `<div class="actions drawer-main-actions">
            ${use.canStart ? '<button id="startUseBtn" class="primary">EMPEZAR CONTADOR</button>' : ''}
            ${r.status === 'pending' ? '<button id="approve" class="primary">APROBAR</button><button id="reject" class="danger">RECHAZAR</button>' : ''}
            <button id="editReservation" class="ghost">EDITAR</button>
            ${paidButton(r)}
            ${use.label ? '' : noShowButton(r)}
            ${refundButton}
        </div>`
        : refundButton && `<div class="actions drawer-main-actions">${refundButton}</div>`;

    $('#reservationDetail').innerHTML = `
        <span class="eyebrow">RESERVA ${esc(r.code || '')}</span>
        <h2>${esc(c.name || 'Sin nombre')}</h2>
        ${r.noShow === true ? '<div class="noshow-banner">NO-SHOW: EL CLIENTE NO LLEGÓ</div>' : ''}
        <div class="status-pill ${esc(calendarStatus(r))}">${esc(statusLabel(r))}</div>
        ${rejectionReason ? `<p class="rejection-reason"><span>MOTIVO DEL RECHAZO</span>${esc(rejectionReason)}</p>` : ''}
        ${r.changeRequest?.status === 'pending' ? `<p class="change-request-banner"><span>EL CLIENTE PIDE</span>${esc(requestedLabel(r.changeRequest))} · <button type="button" class="link-btn" id="goToRequests">VER EN SOLICITUDES</button></p>` : ''}
        ${actions}
        <div class="detail-grid">
            ${[
                ['FECHA', r.date ? `${dayName(r.date)} ${fdate(r.date)}` : ''],
                ['HORA', r.time ? `${ftime(r.time)} – ${ftime(minutesToTime(endMinutes))}` : ''],
                ['DURACIÓN', `${r.duration || 1} H`],
                ['RIGS', rigNames(r)],
                ['TOTAL', money(r.pricing?.total ?? r.total)],
                ['PAGO', paymentLabel(r.payment)],
                ...(paidText(r) ? [['COBRO', paidText(r)]] : []),
                ...(refund?.refundedHNL ? [['REEMBOLSADO', money(refund.refundedHNL)]] : []),
                ...(hasArrived(r) ? [['LLEGÓ', ftime(timeOf(toDate(r.arrivedAt)))]] : []),
                ...(use.label ? [['USO', use.label]] : []),
                ['TELÉFONO', phone],
                ['CORREO', c.email],
                ['CÓDIGO', r.code],
                ['CUENTA', r.uid ? 'Registrada' : 'Sin cuenta']
            ]
                .map((x) => `<div class="detail"><span>${x[0]}</span><strong>${esc(x[1] || 'N/D')}</strong></div>`)
                .join('')}
        </div>
        ${contactLinksHtml({ phone, email: c.email, message })}
        ${whatsappChipsHtml(r)}
        <div class="receipt" id="receiptBox">CARGANDO COMPROBANTE...</div>
        <div class="actions delete-row"><button id="deleteReservation" class="danger ghost-danger">${state.role === 'admin' ? 'ELIMINAR RESERVA' : 'CANCELAR RESERVA'}</button></div>
    `;

    drawer.open('reservation');

    $('#approve')?.addEventListener('click', (e) => approve(r, e.currentTarget));
    $('#reject')?.addEventListener('click', (e) => reject(r, e.currentTarget));
    $('#editReservation')?.addEventListener('click', () => openEditReservation(r));
    $('#paidBtn')?.addEventListener('click', () => openMarkPaid(r));
    $('#unpaidBtn')?.addEventListener('click', (e) => removePaid(r, e.currentTarget));
    $('#startUseBtn')?.addEventListener('click', () => {
        drawer.close();
        hooks.openStart({ reservationId: r.id });
    });
    $('#refundBtn')?.addEventListener('click', () => {
        drawer.close();
        hooks.openRefund(r.id);
    });
    $('#noShowBtn')?.addEventListener('click', (e) => toggleNoShow(r, e.currentTarget));
    $('#deleteReservation')?.addEventListener('click', (e) => removeReservation(r, e.currentTarget));
    $('#goToRequests')?.addEventListener('click', () => {
        drawer.close();
        hooks.showView('solicitudes');
    });

    // El comprobante se carga con el panel ya abierto (getDownloadURL puede tardar).
    const html = await receiptHtml(r);
    const box = $('#receiptBox');
    if (box && drawer.reservationId === id) box.innerHTML = html;
}

const closeDrawerPanel = () => drawer.close();

/*
 * ELIMINAR: libera sus horarios y la borra. Si las reglas de Firestore no
 * permiten borrar reservas, la deja CANCELADA (el horario queda libre igual)
 * y lo avisa. Si se pagó con PayPal, recuerda que el reembolso es aparte.
 */
async function removeReservation(r, button) {
    if (state.role !== 'admin') return cancelReservation(r, button);
    const answer = await confirmDialog({
        title: '¿ELIMINAR RESERVA?',
        message: `${r.code || ''} · ${r.customer?.name || 'Cliente'} · ${fdate(r.date)} ${ftime(r.time)}. Se libera el horario para volver a reservarlo. No se puede deshacer.${runningNote(r.id)}${
            refundInfo(r)?.refundable ? '\nYa pagó: eliminarla NO le devuelve la plata, y después no se puede registrar el reembolso. Si corresponde, hacelo primero en REEMBOLSOS.' : ''
        }`,
        confirmLabel: 'ELIMINAR',
        danger: true
    });
    if (!answer) return;

    const input = { reservation: r, rigIds: releaseRigIds(r), uid: auth.currentUser.uid };
    await withBusy(
        button,
        'ELIMINANDO...',
        async () => {
            try {
                await closeWithSession(r.id, () => deleteReservation(fs, { ...input, mode: 'delete' }));
                toast(`Reserva ${r.code || ''} eliminada. El horario quedó libre.`, 'ok');
                logAction('delete', reservationTarget(r), `${fdate(r.date)} ${ftime(r.time)}`);
            } catch (error) {
                if (error?.code !== 'permission-denied') throw error;
                await closeWithSession(r.id, () => deleteReservation(fs, { ...input, mode: 'cancel' }));
                logAction('delete', reservationTarget(r), 'Cancelada (las reglas no dejan borrarla)');
                toast(`Reserva ${r.code || ''} cancelada y horario liberado. (Las reglas de Firestore no permiten borrarla del todo.)`, 'ok', 6000);
            }
            closeDrawerPanel();
        },
        { error: 'No se pudo eliminar la reserva.' }
    );
}

/*
 * Rol worker (js/roles.js): no borra reservas, las CANCELA (queda en el
 * historial y el horario se libera). Las reglas tampoco le dejan borrar.
 */
async function cancelReservation(r, button) {
    const answer = await confirmDialog({
        title: '¿CANCELAR RESERVA?',
        message: `${r.code || ''} · ${r.customer?.name || 'Cliente'} · ${fdate(r.date)} ${ftime(r.time)}. Queda cancelada y se libera el horario.${runningNote(r.id)}${
            refundInfo(r)?.refundable ? '\nYa pagó: cancelarla NO le devuelve la plata. Avisale a un admin si corresponde un reembolso.' : ''
        }`,
        confirmLabel: 'CANCELAR RESERVA',
        danger: true
    });
    if (!answer) return;
    await withBusy(
        button,
        'CANCELANDO...',
        async () => {
            await closeWithSession(r.id, () => deleteReservation(fs, { reservation: r, rigIds: releaseRigIds(r), uid: auth.currentUser.uid, mode: 'cancel' }));
            logAction('delete', reservationTarget(r), 'Cancelada');
            toast(`Reserva ${r.code || ''} cancelada. El horario quedó libre.`, 'ok');
            closeDrawerPanel();
        },
        { error: 'No se pudo cancelar la reserva.' }
    );
}

async function approve(r, button, { keepDrawer = false } = {}) {
    const ok = await withBusy(button, 'APROBANDO...', () => fs.updateDoc(fs.doc(fs.db, 'reservations', r.id), approvalFor()), {
        success: `Reserva ${r.code || ''} aprobada.`,
        error: 'No se pudo aprobar la reserva.'
    });
    if (!ok) return;
    logAction('approve', reservationTarget(r));
    if (!keepDrawer) closeDrawerPanel();
}

// RECHAZAR pide un motivo opcional (queda en la reserva) y libera sus horarios.
async function reject(r, button, { keepDrawer = false } = {}) {
    const answer = await confirmDialog({
        title: '¿RECHAZAR RESERVA?',
        message: `${r.customer?.name || 'Cliente'} · ${fdate(r.date)} ${ftime(r.time)}. Se liberan sus horarios.`,
        confirmLabel: 'RECHAZAR',
        danger: true,
        reason: true,
        reasonLabel: 'MOTIVO (OPCIONAL, QUEDA EN LA RESERVA)'
    });
    if (!answer) return;
    const ok = await withBusy(
        button,
        'RECHAZANDO...',
        () => closeWithSession(r.id, () => deleteReservation(fs, { reservation: r, rigIds: releaseRigIds(r), uid: state.currentUser.uid, mode: 'reject', reason: answer.reason })),
        { success: `Reserva ${r.code || ''} rechazada.`, error: 'No se pudo rechazar la reserva.' }
    );
    if (!ok) return;
    logAction('reject', reservationTarget(r), answer.reason || '');
    hooks.onReputationChanged();
    if (!keepDrawer) closeDrawerPanel();
}

export function openMarkPaid(r) {
    const method = paymentMethodOf(r);
    modal(`
        <span class="eyebrow">${esc(r.code || 'RESERVA')}</span>
        <h2>COBRAR</h2>
        <form id="paidForm">
            <p class="settings-description">${esc(r.customer?.name || 'Cliente')} · ${esc(fdate(r.date))} ${esc(ftime(r.time))}</p>
            <label>CUÁNTO PAGÓ<input id="paidAmount" type="number" inputmode="decimal" min="0.01" step="0.01" value="${esc(netTotal(r))}" required></label>
            <label>CON QUÉ<select id="paidMethod">${['efectivo', 'tarjeta', 'transferencia']
                .map((m) => `<option value="${m}" ${m === method ? 'selected' : ''}>${PAYMENT_LABELS[m]}</option>`)
                .join('')}</select></label>
            <button class="primary" type="submit">MARCAR PAGADA</button>
        </form>
    `);
    $('#paidForm').onsubmit = async (e) => {
        e.preventDefault();
        const amount = Math.round(Number($('#paidAmount').value) * 100) / 100;
        if (!(amount > 0)) return toast('Poné cuánto pagó.', 'error');
        const paid = {
            at: fs.serverTimestamp(),
            by: state.currentUser.uid,
            byEmail: state.currentUser.email || null,
            amount,
            method: $('#paidMethod').value
        };
        const ok = await withBusy(
            e.submitter || $('#paidForm button[type="submit"]'),
            'GUARDANDO...',
            () => fs.updateDoc(fs.doc(fs.db, 'reservations', r.id), { paid }),
            { success: `Cobrado: ${money(amount)}.`, error: 'No se pudo guardar el pago.' }
        );
        if (!ok) return;
        logAction('paid', reservationTarget(r), `${money(amount)} · ${paymentLabel(paid.method)}`);
        closeModal();
        closeDrawerPanel();
    };
}

async function removePaid(r, button) {
    const answer = await confirmDialog({
        title: '¿QUITAR EL PAGO?',
        message: `${money(r.paid.amount)} · ${paymentLabel(r.paid.method)}. Vuelve a quedar POR COBRAR y sale del cierre de caja.`,
        confirmLabel: 'QUITAR PAGO',
        danger: true
    });
    if (!answer) return;
    const ok = await withBusy(button, '...', () => fs.updateDoc(fs.doc(fs.db, 'reservations', r.id), { paid: null }), {
        success: 'Pago quitado.',
        error: 'No se pudo quitar el pago.'
    });
    if (!ok) return;
    logAction('unpaid', reservationTarget(r), money(r.paid.amount));
    closeDrawerPanel();
}

async function toggleNoShow(r, button) {
    const marking = r.noShow !== true;
    if (marking) {
        const answer = await confirmDialog({
            title: '¿MARCAR NO-SHOW?',
            message: 'Le resta un punto de reputación al cliente.',
            confirmLabel: 'MARCAR NO-SHOW',
            danger: true
        });
        if (!answer) return;
    }
    const ok = await withBusy(button, '...', () => setNoShow(fs, r, marking, state.currentUser.uid), {
        success: marking ? 'Marcada como no-show.' : 'No-show quitado.',
        error: 'No se pudo guardar el no-show.'
    });
    if (!ok) return;
    logAction('noShow', reservationTarget(r), marking ? 'Marcó no-show' : 'Quitó no-show');
    hooks.onReputationChanged();
    closeDrawerPanel();
}

/* ---------------- membresía del cliente (precio) ---------------- */

/*
 * Nivel de membresía y horas gratis que le quedan en el mes, para cotizar
 * una reserva del cliente `uid`. Sin lecturas extra si alcanza lo que ya
 * está en memoria: las reservas del mes en curso y futuras llegan por el
 * listener del calendario. Solo si la fecha cae antes (o no hay con qué
 * saber el nivel de una membresía de PayPal) se consulta Firestore.
 *   - reservation: al EDITAR, si se cobró con la membresía, se respeta ese nivel.
 */
export async function memberContext(uid, { reservation = null } = {}) {
    let membershipDoc = cachedMembership(uid);
    if (membershipDoc === undefined) {
        membershipDoc = null;
        try {
            const snap = await fs.getDoc(fs.doc(fs.db, 'memberships', uid));
            membershipDoc = snap.exists() ? snap.data() : null;
            rememberMembership(uid, membershipDoc);
        } catch (error) {
            if (error?.code !== 'permission-denied') throw error;
        }
    }
    const membership = membershipState(membershipDoc);

    let own = null;
    const fetchOwn = async () => {
        if (own) return;
        const snap = await fs.getDocs(fs.query(fs.collection(fs.db, 'reservations'), fs.where('uid', '==', uid)));
        own = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    };
    const ownReservations = () => own || state.reservations.filter((r) => r.uid === uid);
    const tierOf = (r) => r.membershipTierAtBooking || r.pricing?.membershipTier || null;
    const lastTier = () =>
        tierOf(
            ownReservations()
                .filter(tierOf)
                .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0] || {}
        );

    let tier = reservation?.pricing?.appliedDeal?.kind === 'membership' ? reservation.pricing.membershipTier : null;
    if (!tier && membership.active) {
        if (membership.source === 'manual') tier = membership.tier;
        else {
            if (!lastTier()) await fetchOwn();
            tier = lastTier();
        }
    }

    const perks = perksFor(tier);
    if (!perks) {
        return {
            tier: null,
            note: membership.active && !tier ? 'Membresía de PayPal sin nivel conocido: va sin beneficios.' : '',
            membershipFor: () => null
        };
    }

    // Las horas gratis se cuentan por mes. Lo que está en memoria alcanza
    // desde liveStart; un mes anterior se consulta.
    const startDate = reservation?.date || today();
    if (`${monthOf(startDate)}-01` < state.liveStart) await fetchOwn();

    return {
        tier,
        note: '',
        membershipFor(date) {
            const month = monthOf(date || startDate);
            if (!own && `${month}-01` < state.liveStart) fetchOwn().catch(() => {});
            const used = freeHoursUsed(ownReservations(), month, { exceptId: reservation?.id });
            return { tier, freeHoursLeft: Math.max(0, perks.freeHoursPerMonth - used) };
        }
    };
}

/* ---------------- formulario (NUEVA / EDITAR) ---------------- */

/*
 * Total y simuladores ocupados en vivo, compartido por NUEVA RESERVA y
 * EDITAR: los rigs que otra reserva ya tiene en esa fecha/hora/duración
 * quedan en gris y no se pueden marcar. También avisa si el horario cae
 * en un día cerrado, fuera de horario o en un bloqueo, sin impedirlo.
 */
function wireReservationForm({ prefix, availableRigs, reservation = null, currentRigIds = new Set(), pricingContext = {} }) {
    const field = (k) => $(`#${prefix}${k}`);
    const rigInputs = () => $$(`input[name="${prefix}Rig"]`);

    function calculate() {
        const result = quoteReservation({
            rigs: availableRigs,
            selectedIds: rigInputs()
                .filter((i) => i.checked)
                .map((i) => i.value),
            duration: field('Duration').value,
            date: field('Date').value,
            time: field('Time').value,
            prices: readPrices(state.settings),
            promotions: normalizedPromotions(),
            tuesday: state.settings.tuesdayPromotion !== false,
            membership: pricingContext.context?.membershipFor(field('Date').value) || null,
            original: reservation
        });
        const label = dealLabel(result.pricing);
        field('Total').textContent = label ? `${money(result.pricing.total)} (${label})` : money(result.pricing.total);
        const note = field('PriceNote');
        if (note) {
            note.textContent = result.kept
                ? 'Mismo precio de antes: no cambiaste fecha, hora, duración ni simuladores.'
                : pricingContext.note || pricingContext.context?.note || '';
            note.hidden = !note.textContent;
        }
        return result;
    }

    function warnings(date, time, duration) {
        const out = [];
        if (!date) return out;
        if (date < today()) out.push('La fecha ya pasó.');
        const hours = currentHours();
        if (!dayHours(hours, date)) {
            out.push(`El sitio tiene los ${dayName(date).toLowerCase()} cerrados.`);
            return out;
        }
        const start = hm(time);
        const rows = Array.from({ length: Number(duration) || 1 }, (_, i) => minutesToTime(start + i * 60));
        if (rows.some((t) => isRowClosed(hours, date, t))) out.push('Parte del horario cae fuera del horario de atención.');
        const lock = rows.map((t) => lockdownInRow(state.lockdowns, date, t)).find(Boolean);
        if (lock) out.push(`Hay un bloqueo ${ftime(lock.start)}–${ftime(lock.end)}${lock.reason ? ` (${lock.reason})` : ''}.`);
        return out;
    }

    function markTaken() {
        const date = field('Date').value;
        const time = field('Time').value;
        const duration = field('Duration').value;
        const taken = takenRigIds({
            reservation,
            currentRigIds: [...currentRigIds],
            reservations: state.reservations,
            date,
            time,
            duration,
            rigs: availableRigs,
            hasRig
        });
        rigInputs().forEach((input) => {
            const isTaken = taken.has(input.value);
            if (isTaken) input.checked = false;
            input.disabled = isTaken;
            input.closest('.admin-rig-option').classList.toggle('taken', isTaken);
        });
        const list = warnings(date, time, duration);
        const warn = field('Warn');
        warn.hidden = !list.length;
        warn.innerHTML = list.map((w) => `<span>${esc(w)}</span>`).join('');
        return calculate();
    }

    rigInputs().forEach((input) => input.addEventListener('change', calculate));
    ['Date', 'Time', 'Duration'].forEach((k) => field(k).addEventListener('change', markTaken));
    markTaken();
    return { calculate, markTaken };
}

/*
 * options.prefill: { date, time } para abrir con otra fecha / hora (la que
 * pidió el cliente en SOLICITUDES). options.onSaved corre después de
 * guardar bien.
 */
export function openEditReservation(r, { prefill = null, onSaved = null } = {}) {
    // Los rigs de la reserva aparecen aunque estén desactivados: si no, al
    // guardar se perdían de la reserva sin que nadie los sacara.
    const own = state.rigs.filter((rig) => hasRig(r, rig)).map((rig) => rig.id);
    const availableRigs = activeRigs({ includeIds: own });
    const startDate = prefill?.date || r.date;
    const startTime = prefill?.time || r.time;
    const currentRigIds = new Set(availableRigs.filter((rig) => hasRig(r, rig)).map((rig) => rig.id));
    const paymentOptions = paymentOptionsFor(currentPaymentMethod(r));

    modal(`
        <span class="eyebrow">RESERVA ${esc(r.code || '')}</span>
        <h2>EDITAR RESERVA</h2>
        ${prefill ? `<p class="price-note">El cliente pidió ${esc(fdate(prefill.date))} a las ${esc(ftime(prefill.time))}. Antes era ${esc(fdate(r.date))} a las ${esc(ftime(r.time))}. Revisá y guardá para aprobar.</p>` : ''}
        <form id="editReservationForm">
            <div class="form-row">
                <label>CLIENTE<input id="erName" value="${esc(r.customer?.name || '')}" required autocomplete="off"></label>
                <label>TELÉFONO<input id="erPhone" type="tel" value="${esc(r.customer?.phoneNumber || r.customer?.phone || '')}" placeholder="9999-8888" autocomplete="off"></label>
            </div>
            <label>CORREO<input id="erEmail" type="email" value="${esc(r.customer?.email || '')}" autocomplete="off"></label>
            <div class="form-row">
                <label>FECHA<input id="erDate" type="date" value="${esc(startDate)}" required></label>
                <label>HORA<select id="erTime" required>${timeOptionsHtml(startTime)}</select></label>
            </div>
            <label>DURACIÓN<select id="erDuration">${durationOptionsHtml(r.duration)}</select></label>
            <div>
                <label>SIMULADORES</label>
                <div class="admin-rig-select">${rigOptionsHtml(availableRigs, 'erRig', currentRigIds)}</div>
            </div>
            <label>MÉTODO DE PAGO
                <select id="erPayment">${paymentOptions
                    .map((o) => `<option value="${esc(o.value)}" ${o.selected ? 'selected' : ''}>${esc(o.label)}</option>`)
                    .join('')}</select>
            </label>
            <div id="erWarn" class="form-warn" hidden></div>
            <div class="manual-total"><span>TOTAL</span><strong id="erTotal">L 0</strong></div>
            <p id="erPriceNote" class="price-note" hidden></p>
            <button type="submit" class="primary">GUARDAR CAMBIOS</button>
        </form>
    `);

    const pricingContext = { context: null, note: '' };
    const form = wireReservationForm({ prefix: 'er', availableRigs, reservation: r, currentRigIds, pricingContext });
    const submit = $('#editReservationForm button[type="submit"]');

    // Membresía del cliente: hasta tenerla no se puede guardar un precio nuevo.
    if (r.uid) {
        submit.disabled = true;
        memberContext(r.uid, { reservation: r })
            .then((context) => (pricingContext.context = context))
            .catch((error) => {
                console.error('[EDITAR] Membresía:', error);
                pricingContext.note = 'No se pudo leer la membresía del cliente: el precio nuevo va sin sus beneficios.';
            })
            .finally(() => {
                if (!$('#editReservationForm')) return;
                submit.disabled = false;
                form.calculate();
            });
    }

    $('#editReservationForm').onsubmit = async (event) => {
        event.preventDefault();
        const { pricing, selectedRigs, kept } = form.calculate();
        if (!selectedRigs.length) return toast('Seleccioná al menos un simulador.', 'error');
        const customerUpdate = planCustomerUpdate(r, { name: $('#erName').value, phone: $('#erPhone').value, email: $('#erEmail').value });
        if (customerUpdate.error) return toast(customerUpdate.error, 'error');

        const ok = await withBusy(
            event.currentTarget.querySelector('button[type="submit"]'),
            'GUARDANDO...',
            () =>
                saveReservationEdit(fs, {
                    reservation: r,
                    currentRigIds: [...currentRigIds],
                    date: $('#erDate').value,
                    time: $('#erTime').value,
                    duration: Number($('#erDuration').value),
                    selectedRigs,
                    paymentMethod: $('#erPayment').value,
                    pricing,
                    uid: auth.currentUser.uid,
                    customerUpdate
                }),
            {
                success: customerUpdate.remove.length ? 'Cambios guardados. El bot vuelve a mandarle el WhatsApp al número nuevo.' : 'Cambios guardados.',
                error: 'No se pudieron guardar los cambios.'
            }
        );
        if (ok) {
            const before = Number(r.pricing?.total ?? 0);
            logAction('edit', reservationTarget(r), kept ? 'Mismo precio' : `Total ${money(before)} → ${money(pricing.total)}`);
            await hooks.onReservationEdited(r.id, selectedRigs);
            closeModal();
            closeDrawerPanel();
            if (typeof onSaved === 'function') await onSaved();
        } else if ($('#editReservationForm')) {
            form.markTaken();
        }
    };
}

/*
 * NUEVA RESERVA. Desde una celda vacía llega con la fecha, la hora y el
 * simulador ya elegidos; desde el perfil de un usuario, con su cuenta.
 *
 * CLIENTE busca entre las cuentas registradas: al elegir una, la reserva
 * queda a su nombre (uid) y se cobra con su membresía (descuento y horas
 * gratis), igual que si la hubiera hecho en el sitio. Sin elegir cuenta,
 * es una reserva sin cuenta como antes.
 */
export function openNewReservation({ date = today(), time = '', rigId = '', customer = null } = {}) {
    const availableRigs = activeRigs();

    modal(`
        <span class="eyebrow">RESERVA ADMINISTRATIVA</span>
        <h2>NUEVA RESERVA</h2>
        <form id="manualReservationForm">
            <label>CLIENTE
                <span class="customer-picker">
                    <input id="mrName" type="text" required autocomplete="off" placeholder="Nombre, o buscá una cuenta registrada">
                    <span id="mrMatches" class="search-results" hidden></span>
                </span>
            </label>
            <div id="mrLinked" class="linked-account" hidden></div>
            <div class="form-row">
                <label>CORREO<input id="mrUser" type="text" placeholder="Opcional" autocomplete="off"></label>
                <label>TELÉFONO<input id="mrPhone" type="tel" placeholder="Opcional" autocomplete="off"></label>
            </div>
            <div class="form-row">
                <label>FECHA<input id="mrDate" type="date" value="${esc(date)}" required></label>
                <label>HORA<select id="mrTime" required>${timeOptionsHtml(time)}</select></label>
            </div>
            <label>DURACIÓN<select id="mrDuration">${durationOptionsHtml(1)}</select></label>
            <div>
                <label>SIMULADORES</label>
                <div class="admin-rig-select">${rigOptionsHtml(availableRigs, 'mrRig', new Set(rigId ? [rigId] : []))}</div>
            </div>
            <div class="form-row">
                <label>MÉTODO DE PAGO
                    <select id="mrPayment">
                        <option value="efectivo">EFECTIVO</option>
                        <option value="transferencia">TRANSFERENCIA</option>
                        <option value="tarjeta">TARJETA</option>
                    </select>
                </label>
                <label>ESTADO
                    <select id="mrStatus">
                        <option value="approved">APROBADA</option>
                        <option value="pending">PENDIENTE</option>
                    </select>
                </label>
            </div>
            <div id="mrWarn" class="form-warn" hidden></div>
            <div class="manual-total"><span>TOTAL</span><strong id="mrTotal">L 0</strong></div>
            <p id="mrPriceNote" class="price-note" hidden></p>
            <button type="submit" class="primary">CREAR RESERVA</button>
        </form>
    `);

    const pricingContext = { context: null, note: '' };
    const form = wireReservationForm({ prefix: 'mr', availableRigs, pricingContext });
    let linked = null;
    let linkGeneration = 0;

    const nameInput = $('#mrName');
    const matchesBox = $('#mrMatches');

    function renderLinked() {
        const box = $('#mrLinked');
        if (!box) return;
        box.hidden = !linked;
        if (!linked) return;
        const tier = pricingContext.context?.tier;
        box.innerHTML = `<span>CUENTA</span><strong>${esc(linked.name || linked.email || 'Cuenta')}</strong><small>${esc(
            [linked.email, linked.phone].filter(Boolean).join(' · ')
        )}</small>${tier ? `<b class="member-badge member-${esc(tier.toLowerCase())}">${esc(tier.toUpperCase())}</b>` : ''}<button type="button" class="link-btn" id="mrUnlink">QUITAR</button>`;
        $('#mrUnlink').onclick = () => link(null);
    }

    async function link(user) {
        const generation = ++linkGeneration;
        linked = user;
        pricingContext.context = null;
        pricingContext.note = '';
        if (user) {
            nameInput.value = user.name || nameInput.value;
            if (user.email) $('#mrUser').value = user.email;
            if (user.phone) $('#mrPhone').value = user.phone;
        }
        matchesBox.hidden = true;
        renderLinked();
        form.calculate();
        if (!user) return;
        try {
            const context = await memberContext(user.id);
            if (generation !== linkGeneration || !$('#manualReservationForm')) return;
            pricingContext.context = context;
        } catch (error) {
            console.error('[NUEVA RESERVA] Membresía:', error);
            pricingContext.note = 'No se pudo leer la membresía del cliente: va sin sus beneficios.';
        }
        renderLinked();
        form.calculate();
    }

    let directoryReady = null;
    const ensureDirectory = () => (directoryReady = directoryReady || loadUserDirectory(fs).catch(() => []));

    function renderMatches() {
        if (linked) {
            matchesBox.hidden = true;
            return;
        }
        const text = nameInput.value.trim();
        const found = searchUsers(text);
        matchesBox.hidden = !found.length;
        matchesBox.innerHTML = found
            .map(
                (u, i) => `<button type="button" class="search-hit" data-user-hit="${i}"><span><strong>${esc(u.name || u.email)}</strong><small>${esc(
                    [u.email, u.phone].filter(Boolean).join(' · ')
                )}</small></span></button>`
            )
            .join('');
        matchesBox.querySelectorAll('[data-user-hit]').forEach((b) => {
            b.onclick = () => link(found[Number(b.dataset.userHit)]);
        });
    }

    nameInput.addEventListener('focus', () => ensureDirectory().then(() => loadMembershipDocs(fs)));
    nameInput.addEventListener('input', () => ensureDirectory().then(renderMatches));
    nameInput.addEventListener('blur', () => setTimeout(() => (matchesBox.hidden = true), 200));
    $('#mrDate').addEventListener('change', () => form.calculate());

    if (customer) link(customer);
    else nameInput.focus();

    $('#manualReservationForm').onsubmit = async (event) => {
        event.preventDefault();
        const { pricing, selectedRigs } = form.calculate();
        const name = nameInput.value.trim();
        if (!name) return toast('Ingresá el nombre del cliente.', 'error');
        if (!selectedRigs.length) return toast('Seleccioná al menos un simulador.', 'error');

        const code = `ADM-${Date.now().toString().slice(-6)}`;
        const date = $('#mrDate').value;
        let created = null;
        const ok = await withBusy(
            event.currentTarget.querySelector('button[type="submit"]'),
            'CREANDO...',
            async () => {
                created = await createManualReservation(fs, {
                    date,
                    time: $('#mrTime').value,
                    duration: Number($('#mrDuration').value),
                    selectedRigs,
                    customer: { name, email: $('#mrUser').value.trim(), phone: $('#mrPhone').value.trim() },
                    paymentMethod: $('#mrPayment').value,
                    status: $('#mrStatus').value,
                    code,
                    uid: auth.currentUser.uid,
                    adminEmail: state.currentUser?.email || null,
                    pricing,
                    customerUid: linked?.id || null,
                    membershipTier: linked ? pricingContext.context?.tier || null : null
                });
            },
            { success: `Reserva ${code} creada.`, error: 'No se pudo crear la reserva.' }
        );
        if (ok) {
            logAction(
                'create',
                { type: 'reservation', id: created?.id || code, label: `${code} · ${name}` },
                `${fdate(date)} · ${money(pricing.total)}${linked ? ' · cuenta vinculada' : ''}`
            );
            closeModal();
            $('#calendarDate').value = date;
            renderCalendar();
        } else if ($('#manualReservationForm')) {
            form.markTaken();
        }
    };
}

