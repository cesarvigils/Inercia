/*
 * UTILIZACIÓN DE RIGS: quién está en cada simulador, desde qué hora y
 * cuánto le queda. Se ve en RESUMEN y en RIGS (que también ve el empleado).
 * La lógica está en use-logic.js y las escrituras en use-writes.js.
 */

import { alertsOn, noticeUse } from './alerts.js';
import { isMarkedPaid, owesPayment, stillOwed } from './cash-logic.js';
import { ftime, money, plural, todayIn } from './format.js';
import { esc } from './html-safety.js';
import { $, $$, activeRigs, closeModal, findReservation, fs, hasRig, hooks, logAction, modal, releaseRigIds, reservationRigs, reservationTarget, state, today } from './panel.js';
import { normalizedPromotions } from './promos-view.js';
import { bookedWindow, currentPaymentMethod, dealLabel, hm, quoteReservation, takenRigIds } from './reservation-logic.js';
import { createManualReservation, deleteReservation, saveReservationEdit } from './reservation-writes.js';
import { wheelHtml } from './rigs-view.js';
import { PAYMENT_LABELS } from './sales-logic.js';
import { readPrices } from './settings-logic.js';
import { confirmDialog, toast, toastError, withBusy } from './ui.js';
import {
    bookingTimes, clock, endMs, shouldAlert, stageOf, finishedSessions, isRunning, minutesOf, rigMinutes, sameRigTypes, sessionOf, sessionOnRig, sessionRigs,
    spanLabel, startMs, timeOf, timeToday, usedMinutes
} from './use-logic.js';
import { endSession, moveSession, startSession } from './use-writes.js';

const NO_NAME = 'Cliente sin reserva';
const HOURS = [1, 2, 3, 4, 5, 6];
const minutesNow = () => hm(timeOf(new Date()));
const timeLabel = (ms) => ftime(timeOf(new Date(ms)));
const rigsText = (rigs) => rigs.map((rig) => rig.name).join(', ');
const sessionTarget = (s) => ({ type: 'session', id: s.id, label: `${s.customerName} · ${rigsText(s.rigs)}` });
const finishMs = (s) => startMs(s) + minutesOf(s, s.reservationId && findReservation(s.reservationId)) * 60_000;

/* Reservas aprobadas de hoy que todavía no empezaron su contador. */
const waiting = () =>
    state.reservations
        .filter((r) => r.date === today() && r.status === 'approved' && !r.noShow && !sessionOf(state.sessions, r.id))
        .sort((a, b) => String(a.time).localeCompare(String(b.time)));

/* ---------------- tarjetas ---------------- */

function rigCard(rig, queue, now) {
    const card = (kind, action, title, note) => `<button type="button" class="use-rig ${kind}" ${action}>
        ${wheelHtml(rig)}<strong>${esc(rig.name)}</strong>${title}<small>${note}</small></button>`;
    const session = sessionOnRig(state.sessions, rig.id);
    if (session) {
        return card('busy', `data-session="${esc(session.id)}"`,
            `<b class="use-clock" ${clockAttrs(session)}></b>`,
            `${esc(session.customerName)}<br>Desde ${esc(timeLabel(startMs(session)))}`);
    }
    if (rig.status === 'maintenance') return card('off', 'disabled', '', 'Mantenimiento');
    const mine = queue.filter((r) => hasRig(r, rig) && bookedWindow(r)[1] > now);
    const [next] = mine;
    // Su reserva ya es: se ofrece empezarla desde 15 minutos antes.
    if (next && now >= bookedWindow(next)[0] - 15) {
        return card('due', `data-start-reservation="${esc(next.id)}"`, '<b class="use-start">EMPEZAR</b>', `${esc(next.customer?.name || 'Sin nombre')}<br>Reservó ${esc(ftime(next.time))}`);
    }
    const used = Math.round(rigMinutes(state.sessions, rig.id, today()));
    return card('', `data-start-rig="${esc(rig.id)}"`, '<b class="use-free">Libre</b>',
        next ? `Reservado a las ${esc(ftime(next.time))}` : used ? `Hoy: ${esc(spanLabel(used))}` : 'Sin uso hoy');
}

function historyHtml(open) {
    const list = finishedSessions(state.sessions, today());
    if (!list.length) return '';
    const total = list.reduce((sum, s) => sum + usedMinutes(s) * s.rigs.length, 0);
    return `<details class="use-history"${open ? ' open' : ''}><summary>TERMINADOS HOY <b>${list.length}</b><span>${esc(spanLabel(total))} de uso</span></summary>
        ${list
            .map((s) => {
                const paidFor = minutesOf(s, s.reservationId && findReservation(s.reservationId));
                return `<button type="button" class="use-row" ${s.reservationId ? `data-reservation="${esc(s.reservationId)}"` : 'disabled'}>
                    <b>${esc(timeLabel(startMs(s)))} a ${esc(timeLabel(endMs(s)))}</b><strong>${esc(s.customerName)}</strong><span>${esc(rigsText(s.rigs))}</span>
                    <em>${esc(spanLabel(usedMinutes(s)))}<small> de ${esc(spanLabel(paidFor))}</small></em></button>`;
            })
            .join('')}</details>`;
}

let lastHtml = '';

export function renderUse() {
    const boxes = $$('[data-rig-use]');
    if (!state.currentUser || !boxes.length) return;
    if (state.sessionsError) {
        boxes.forEach((box) => (box.innerHTML = `<h3>UTILIZACIÓN DE RIGS</h3><p class="settings-description">${state.sessionsError === 'permission-denied' ? 'Falta publicar las reglas nuevas de Firestore (firestore.rules) para usar los contadores.' : 'No se pudieron cargar los contadores. Recargá la página.'}</p>`));
        lastHtml = '';
        renderRunning([]);
        return;
    }
    const rigs = state.rigs.filter((rig) => rig.status !== 'disabled');
    const running = state.sessions.filter(isRunning);
    renderRunning(running);
    const busy = rigs.filter((rig) => sessionOnRig(state.sessions, rig.id)).length;
    const queue = waiting();
    const now = minutesNow();
    const html = `<div class="use-head"><h3>UTILIZACIÓN DE RIGS</h3><p>${running.length ? `${busy} de ${rigs.length} en uso` : 'Todos libres'}</p>
            <button type="button" class="primary" data-start-new>EMPEZAR CONTADOR</button></div>
        <div class="use-rigs">${rigs.map((rig) => rigCard(rig, queue, now)).join('')}</div>`;
    const history = [html, historyHtml(false)].join('');
    // Solo si algo cambió: si no, los volantes empezarían de nuevo a cada rato.
    if (history !== lastHtml || boxes.some((box) => !box.childElementCount)) {
        boxes.forEach((box) => {
            const open = box.querySelector('.use-history')?.open;
            box.innerHTML = html + historyHtml(open);
        });
        lastHtml = history;
    }
    tick();
}

/* Lo que dice un contador: lo que queda, o lo que lleva de más. */
const clockText = (left) => (left >= 0 ? clock(left) : `+${clock(-left)}`);
const clockAttrs = (s) => `data-until="${finishMs(s)}"`;

/* El contador corriendo de una reserva, para el calendario de RESERVAS. */
export function reservationClock(reservationId) {
    const s = sessionOf(state.sessions, reservationId);
    if (!isRunning(s)) return null;
    const left = finishMs(s) - Date.now();
    return { id: s.id, until: finishMs(s), html: `<span class="booking-clock${left < 0 ? ' over' : ''}" ${clockAttrs(s)}>${clockText(left)}</span>` };
}

/* Arriba de RESERVAS: todos los que están corriendo, sin importar el día que se ve. */
function renderRunning(running) {
    const html = running
        .slice()
        .sort((a, b) => finishMs(a) - finishMs(b))
        .map((s) => `<button type="button" class="running" data-session="${esc(s.id)}"><b class="use-clock" ${clockAttrs(s)}>${clockText(finishMs(s) - Date.now())}</b><strong>${esc(s.customerName)}</strong><small>${esc(rigsText(s.rigs))}</small></button>`)
        .join('');
    const box = $('#runningNow');
    box.hidden = !html;
    box.innerHTML = html;
}

/* ---------------- avisos ---------------- */

const SHOWN = 'admin:useAlerts';
const stages = new Map(); // contador + hora en que termina -> etapa
let shown = [];
try {
    shown = JSON.parse(sessionStorage.getItem(SHOWN)) || [];
} catch {
    // Sin storage: al recargar puede repetirse un aviso.
}

function alertUse(s, stage, left) {
    const next = waiting().find((r) => s.rigs.some((rig) => hasRig(r, rig)) && bookedWindow(r)[1] > minutesNow());
    const title = stage === 'over' ? 'Se terminó el tiempo' : `Quedan ${Math.max(1, Math.ceil(left / 60_000))} minutos`;
    const body = `${s.customerName}, ${rigsText(s.rigs)}`;
    let root = $('#useAlerts');
    if (!root) {
        root = document.createElement('div');
        root.id = 'useAlerts';
        root.setAttribute('role', 'alert');
        document.body.append(root);
    }
    root.querySelector(`[data-alert="${CSS.escape(s.id)}"]`)?.remove();
    const card = document.createElement('div');
    card.className = `use-alert ${stage}`;
    card.dataset.alert = s.id;
    card.innerHTML = `<b>${esc(title)}</b><p>${esc(body)}${next ? `<br>Después viene ${esc(next.customer?.name || 'otra reserva')} a las ${esc(ftime(next.time))}` : ''}</p>
        <div><button type="button" class="primary" data-see>VER CONTADOR</button><button type="button" class="ghost" data-close>CERRAR</button>${alertsOn() ? '' : '<button type="button" class="ghost" data-sound>ACTIVAR SONIDO</button>'}</div>`;
    const see = () => { card.remove(); openSession(s.id); };
    card.querySelector('[data-see]').onclick = see;
    card.querySelector('[data-close]').onclick = () => card.remove();
    card.querySelector('[data-sound]')?.addEventListener('click', (event) => {
        event.currentTarget.remove();
        if (!alertsOn()) $('#alertsToggle').click();
    });
    root.append(card);
    noticeUse(`${title}: ${s.customerName}`, rigsText(s.rigs), see);
}

function checkAlerts(now) {
    const running = state.sessions.filter(isRunning);
    for (const s of running) {
        const key = `${s.id}|${finishMs(s)}`;
        const left = finishMs(s) - now;
        const stage = stageOf(left);
        const before = stages.get(key);
        if (before === stage) continue;
        stages.set(key, stage);
        // Le sumaron tiempo: el aviso anterior ya no va.
        if (!stage) $(`[data-alert="${CSS.escape(s.id)}"]`)?.remove();
        const mark = `${key}|${stage}`;
        if (!shouldAlert(before, stage) || shown.includes(mark)) continue;
        shown = [...shown, mark].slice(-60);
        try {
            sessionStorage.setItem(SHOWN, JSON.stringify(shown));
        } catch {
            // Igual que arriba.
        }
        alertUse(s, stage, left);
    }
    // Lo terminaron (o cerraron sesión): su aviso se va solo.
    $$('[data-alert]').forEach((card) => { if (!running.some((s) => s.id === card.dataset.alert)) card.remove(); });
}

function tick() {
    const now = Date.now();
    $$('[data-until]').forEach((el) => {
        const left = Number(el.dataset.until) - now;
        el.textContent = clockText(left);
        el.title = left >= 0 ? 'Tiempo que queda' : 'Tiempo de más';
        const box = el.closest('.use-rig, .use-now, .running') || el;
        box.classList.toggle('over', left < 0);
        box.classList.toggle('soon', stageOf(left) === 'soon');
    });
    checkAlerts(now);
}

/* ---------------- empezar ---------------- */

const methodOptions = ['efectivo', 'tarjeta', 'transferencia'].map((m) => `<option value="${m}">${PAYMENT_LABELS[m]}</option>`).join('');

/* Por qué no se puede usar este simulador ahora ("" si está libre). */
function blockedBy(rig, times, duration, date) {
    if (rig.status === 'maintenance') return 'EN MANTENIMIENTO';
    if (sessionOnRig(state.sessions, rig.id)) return 'EN USO';
    const clash = (time) => takenRigIds({ reservations: state.reservations, date, time, duration, rigs: [rig], hasRig }).has(rig.id);
    if (!times.every(clash)) return '';
    const start = hm(times.at(-1));
    const r = state.reservations
        .filter((x) => x.date === date && ['pending', 'approved'].includes(x.status) && x.time && hasRig(x, rig))
        .find((x) => bookedWindow(x)[0] < start + duration * 60 && start < bookedWindow(x)[1]);
    return r ? `RESERVADO ${ftime(r.time)}` : 'RESERVADO';
}

export function openStart({ reservationId = '', rigId = '' } = {}) {
    if (state.sessionsError) return toast('Falta publicar las reglas nuevas de Firestore para usar los contadores.', 'error');
    const list = waiting();
    const rigs = activeRigs();
    const nowTime = timeOf(new Date());
    modal(`
        <span class="eyebrow">UTILIZACIÓN DE RIGS</span>
        <h2>EMPEZAR CONTADOR</h2>
        <form id="useForm">
            <div class="segmented" role="group" aria-label="¿Tiene reserva?">
                <button class="filter" type="button" data-use-kind="walkin">SIN RESERVA</button><button class="filter" type="button" data-use-kind="booked">CON RESERVA</button>
            </div>
            <div data-kind-box="booked" hidden>
                <label>RESERVA DE HOY<select id="useReservation">${list.length
                    ? list.map((r) => `<option value="${esc(r.id)}">${esc(`${ftime(r.time)} · ${r.customer?.name || 'Sin nombre'} · ${rigsText(reservationRigs(r))}`)}</option>`).join('')
                    : '<option value="">No hay reservas aprobadas sin empezar</option>'}</select></label>
                <p id="useBookedNote" class="settings-description"></p>
            </div>
            <div data-kind-box="walkin">
                <label>NOMBRE (OPCIONAL)<input id="useName" maxlength="80" autocomplete="off" placeholder="${NO_NAME}"></label>
                <label>TIEMPO</label>
                <div class="use-hours" role="group" aria-label="Tiempo">${HOURS.map((h) => `<button class="filter" type="button" data-use-hours="${h}">${h} H</button>`).join('')}</div>
                <label>SIMULADORES</label>
                <div class="admin-rig-select">${rigs
                    .map((rig) => `<label class="admin-rig-option"><input type="checkbox" name="useRig" value="${esc(rig.id)}"${rig.id === rigId ? ' checked' : ''}><span>${esc(rig.name)}</span><small class="taken-label"></small></label>`)
                    .join('')}</div>
                <div class="form-row">
                    <label>CÓMO PAGA<select id="useMethod">${methodOptions}</select></label>
                    <label class="check" id="usePaidBox"><input id="usePaid" type="checkbox">YA PAGÓ</label>
                </div>
                <div class="manual-total"><span>TOTAL</span><strong id="useTotal">L 0</strong></div>
            </div>
            <label>EMPEZÓ A LAS<input id="useTime" type="time" value="${nowTime}" required></label>
            <button type="submit" class="primary">EMPEZAR</button>
        </form>
    `);
    let kind = reservationId ? 'booked' : 'walkin';
    let hours = 1;
    // Si no tocan la hora, vale el momento de EMPEZAR (el formulario pudo quedar abierto).
    let typedTime = false;
    const startedAt = () => (typedTime ? timeToday($('#useTime').value) : new Date());
    const chosen = () => list.find((r) => r.id === $('#useReservation').value) || null;
    const checked = () => $$('input[name="useRig"]').filter((x) => x.checked).map((x) => x.value);

    function booking() {
        const at = startedAt() || new Date();
        const date = todayOf(at);
        const times = bookingTimes(timeOf(at));
        const selectedIds = checked();
        // La primera media hora en que todos los elegidos están libres.
        const taken = (time) => takenRigIds({ reservations: state.reservations, date, time, duration: hours, rigs, hasRig });
        const time = times.find((t) => !selectedIds.some((id) => taken(t).has(id))) || null;
        const quote = quoteReservation({
            rigs, selectedIds, duration: hours, date, time: time || times[0], prices: readPrices(state.settings),
            promotions: normalizedPromotions(), tuesday: state.settings.tuesdayPromotion !== false
        });
        return { at, date, times, time, ...quote };
    }

    function draw() {
        $$('[data-use-kind]').forEach((b) => b.classList.toggle('active', b.dataset.useKind === kind));
        $$('[data-kind-box]').forEach((box) => (box.hidden = box.dataset.kindBox !== kind));
        $$('[data-use-hours]').forEach((b) => b.classList.toggle('active', Number(b.dataset.useHours) === hours));
        $('#usePaidBox').hidden = $('#useMethod').value === 'transferencia';
        const { date, times } = booking();
        $$('input[name="useRig"]').forEach((input) => {
            const why = blockedBy(rigs.find((rig) => rig.id === input.value), times, hours, date);
            if (why) input.checked = false;
            input.disabled = Boolean(why);
            const option = input.closest('.admin-rig-option');
            option.classList.toggle('taken', Boolean(why));
            option.querySelector('.taken-label').textContent = why;
        });
        const { pricing } = booking();
        const deal = dealLabel(pricing);
        $('#useTotal').textContent = `${money(pricing.total)}${deal ? ` (${deal})` : ''}`;
        const r = chosen();
        $('#useBookedNote').textContent = r
            ? `${plural(Number(r.duration) || 1, 'hora', 'horas')}. ${owesPayment(r) ? `Falta cobrar ${money(r.pricing?.total)}.` : 'Ya está pagada.'}`
            : 'Las pendientes hay que aprobarlas primero en RESERVAS.';
    }

    if (reservationId && list.some((r) => r.id === reservationId)) $('#useReservation').value = reservationId;
    $$('[data-use-kind]').forEach((b) => (b.onclick = () => { kind = b.dataset.useKind; draw(); }));
    $$('[data-use-hours]').forEach((b) => (b.onclick = () => { hours = Number(b.dataset.useHours); draw(); }));
    $('#useTime').addEventListener('input', () => (typedTime = true));
    $('#useForm').addEventListener('change', draw);
    draw();

    $('#useForm').onsubmit = async (event) => {
        event.preventDefault();
        const button = $('#useForm button[type="submit"]');
        const at = startedAt();
        if (!at) return toast('Esa hora todavía no llega.', 'error');
        if (kind === 'booked') {
            const r = chosen();
            if (!r) return toast('Elegí una reserva.', 'error');
            const ok = await withBusy(button, 'EMPEZANDO...', () => startFor(r, at), { success: 'Contador empezado.', error: 'No se pudo empezar.' });
            if (ok) closeModal();
            return;
        }
        const { date, time, selectedRigs, pricing } = booking();
        if (!selectedRigs.length) return toast('Elegí al menos un simulador.', 'error');
        if (!time) return toast('Esos simuladores no están libres a la misma hora. Elegí otros o empezalos por separado.', 'error');
        const name = $('#useName').value.trim() || NO_NAME;
        const method = $('#useMethod').value;
        const paid = method !== 'transferencia' && $('#usePaid').checked;
        const ok = await withBusy(button, 'EMPEZANDO...', () => startWalkIn({ at, date, time, hours, selectedRigs, pricing, name, method, paid }), {
            success: 'Contador empezado.', error: 'No se pudo empezar.'
        });
        if (ok) closeModal();
        else if ($('#useForm')) draw();
    };
}

const todayOf = (date) => todayIn(date);

/* Los simuladores de la reserva como están en RIGS (las viejas no traen su id). */
const realRigs = (r) => sessionRigs(state.rigs.filter((rig) => hasRig(r, rig)));

async function startFor(r, startedAt) {
    const rigs = realRigs(r);
    if (!rigs.length) throw Object.assign(new Error('Esta reserva no tiene simuladores. Editala primero.'), { userFacing: true });
    const session = { rigs, customerName: r.customer?.name || 'Sin nombre' };
    const id = await startSession(fs, { ...session, startedAt, minutes: (Number(r.duration) || 1) * 60, reservation: r, user: state.currentUser });
    logAction('useStart', sessionTarget({ id, ...session }), `${r.code || ''} · ${ftime(timeOf(startedAt))}`);
}

async function startWalkIn({ at, date, time, hours, selectedRigs, pricing, name, method, paid }) {
    const user = state.currentUser;
    const code = `ADM-${Date.now().toString().slice(-6)}`;
    const { id, reservationRigs: rigs } = await createManualReservation(fs, {
        date, time, duration: hours, selectedRigs, customer: { name }, paymentMethod: method, status: 'approved', code,
        uid: user.uid, adminEmail: user.email || null, pricing,
        extra: {
            walkIn: true,
            ...(paid && pricing.total > 0 && { paid: { at: fs.serverTimestamp(), by: user.uid, byEmail: user.email || null, amount: pricing.total, method } })
        }
    });
    const session = { rigs: sessionRigs(selectedRigs), customerName: name };
    try {
        const sessionId = await startSession(fs, { ...session, startedAt: at, minutes: hours * 60, reservation: { id, code }, walkIn: true, user });
        logAction('useStart', sessionTarget({ id: sessionId, ...session }), `Sin reserva · ${hours} h · ${money(pricing.total)}${paid ? ' · pagado' : ''}`);
    } catch (error) {
        // Otra persona lo empezó en ese instante: la reserva recién creada no queda.
        await deleteReservation(fs, { reservation: { id, date, time, duration: hours }, rigIds: rigs.map((rig) => rig.id), uid: user.uid, mode: 'cancel' })
            .then(() => paid && fs.updateDoc(fs.doc(fs.db, 'reservations', id), { paid: null }))
            .catch((e) => toastError(e, `Quedó creada la reserva ${code}. Cancelala en RESERVAS.`));
        throw error;
    }
}

/* ---------------- un contador ---------------- */

export function openSession(id) {
    const s = state.sessions.find((x) => x.id === id);
    if (!s || !isRunning(s)) return;
    const r = s.reservationId ? findReservation(s.reservationId) : null;
    const candidates = s.walkIn || !r ? waiting().filter((x) => x.id !== s.reservationId) : [];
    const owed = r ? (owesPayment(r) ? Number(r.pricing?.total) || 0 : stillOwed(r)) : 0;
    const minutes = minutesOf(s, r);
    modal(`
        <span class="eyebrow">${esc(rigsText(s.rigs))}</span>
        <h2>${esc(s.customerName)}</h2>
        <div class="use-now"><b class="use-clock" data-until="${finishMs(s)}"></b>
            <p>Empezó ${esc(timeLabel(startMs(s)))} · ${esc(spanLabel(minutes))} · termina ${esc(timeLabel(finishMs(s)))}${owed ? `<br><strong>Falta cobrar ${money(owed)}</strong>` : ''}</p></div>
        <form id="sessionForm">
            <div class="form-row">
                <label>EMPEZÓ A LAS<input id="ssStart" type="time" value="${timeOf(new Date(startMs(s)))}" required></label>
                <label>TERMINÓ A LAS<input id="ssEnd" type="time"><small class="field-hint">Vacío: ahora mismo.</small></label>
            </div>
            <button class="primary" type="submit">TERMINAR</button>
        </form>
        <div class="actions use-actions">
            ${r ? '<button type="button" class="ghost" id="ssMore">MÁS TIEMPO</button>' : ''}
            ${r ? '<button type="button" class="ghost" id="ssOpen">VER RESERVA</button>' : ''}
            <button type="button" class="ghost" id="ssFix">CORREGIR INICIO</button>
        </div>
        ${candidates.length ? `<div class="use-link"><label>¿SÍ TENÍA RESERVA?<select id="ssLink"><option value="">Elegí cuál</option>${candidates
            .map((x) => `<option value="${esc(x.id)}">${esc(`${ftime(x.time)} · ${x.customer?.name || 'Sin nombre'} · ${rigsText(reservationRigs(x))}`)}</option>`)
            .join('')}</select></label><button type="button" class="ghost" id="ssLinkBtn">VINCULAR</button></div>` : ''}
        <button type="button" class="link-btn" id="ssVoid">Se empezó por error, borrarlo</button>
    `);
    tick();

    $('#ssOpen')?.addEventListener('click', () => { closeModal(); hooks.openReservation(r.id); });
    $('#ssMore')?.addEventListener('click', () => hooks.openEditReservation(r));
    $('#ssFix').onclick = (e) => fixStart(s, e.currentTarget);
    $('#ssVoid').onclick = (e) => voidSession(s, r, e.currentTarget);
    $('#ssLinkBtn')?.addEventListener('click', (e) => {
        const target = candidates.find((x) => x.id === $('#ssLink').value);
        if (!target) return toast('Elegí la reserva.', 'error');
        linkSession(s, r, target, e.currentTarget);
    });
    $('#sessionForm').onsubmit = async (event) => {
        event.preventDefault();
        const endedAt = $('#ssEnd').value ? timeToday($('#ssEnd').value) : new Date();
        if (!endedAt) return toast('Esa hora todavía no llega.', 'error');
        if (endedAt.getTime() < startMs(s)) return toast('No puede terminar antes de empezar.', 'error');
        const used = spanLabel((endedAt.getTime() - startMs(s)) / 60_000);
        const ok = await withBusy(event.submitter || $('#sessionForm .primary'), 'TERMINANDO...', () => endSession(fs, { session: s, endedAt, user: state.currentUser }), {
            success: `${s.customerName}: ${used} de uso.`, error: 'No se pudo terminar.'
        });
        if (!ok) return;
        logAction('useEnd', sessionTarget(s), `${ftime(timeOf(new Date(startMs(s))))} a ${ftime(timeOf(endedAt))} · ${used} de ${spanLabel(minutes)}`);
        closeModal();
        const current = r && findReservation(r.id);
        if (current && owesPayment(current)) hooks.openMarkPaid(current);
        else if (current && stillOwed(current)) toast(`Falta cobrar ${money(stillOwed(current))} de la reserva ${current.code || ''}.`, 'error', 8000);
    };
}

async function fixStart(s, button) {
    const at = timeToday($('#ssStart').value);
    if (!at) return toast('Esa hora todavía no llega.', 'error');
    const ok = await withBusy(button, '...', () => fs.updateDoc(fs.doc(fs.db, 'sessions', s.id), { startedAt: fs.timestampFromDate(at), date: todayOf(at) }), {
        success: `Empezó a las ${ftime(timeOf(at))}.`, error: 'No se pudo corregir.'
    });
    if (!ok) return;
    logAction('useEdit', sessionTarget(s), `${ftime(timeOf(new Date(startMs(s))))} → ${ftime(timeOf(at))}`);
    closeModal();
}

async function voidSession(s, r, button) {
    const own = s.walkIn && r;
    if (own && isMarkedPaid(r)) return toast('Ya está cobrada. Abrí la reserva y quitá el pago, o registrá el reembolso.', 'error', 6000);
    const answer = await confirmDialog({
        title: '¿BORRAR ESTE CONTADOR?',
        message: own ? 'También se cancela la reserva que se le creó. No queda como venta.' : 'La reserva no cambia y se puede volver a empezar.',
        confirmLabel: 'BORRAR',
        danger: true
    });
    if (!answer) return;
    const ok = await withBusy(button, 'BORRANDO...', async () => {
        await endSession(fs, { session: s, endedAt: new Date(), voided: true, user: state.currentUser });
        if (own) await cancelWalkIn(r);
    }, { success: 'Contador borrado.', error: 'No se pudo borrar.' });
    if (!ok) return;
    logAction('useVoid', sessionTarget(s));
    closeModal();
}

const cancelWalkIn = (r) => deleteReservation(fs, { reservation: r, rigIds: releaseRigIds(r), uid: state.currentUser.uid, mode: 'cancel' });

/*
 * Se empezó como SIN RESERVA y sí tenía. El contador pasa a su reserva, la
 * que se creó sola se cancela (si no, la venta saldría dos veces) y la suya
 * queda en los simuladores donde de verdad está.
 */
async function linkSession(s, created, target, button) {
    if (created && isMarkedPaid(created)) return toast('Ya se cobró como sin reserva. Quitá ese pago primero en VER RESERVA.', 'error', 6000);
    const reserved = realRigs(target);
    if (!sameRigTypes(s.rigs, reserved)) return toast(`Esa reserva es de ${rigsText(reserved)}. Editala primero para que coincida con los simuladores en uso.`, 'error', 7000);
    let moved = true;
    const ok = await withBusy(button, 'VINCULANDO...', async () => {
        await fs.updateDoc(fs.doc(fs.db, 'sessions', s.id), {
            reservationId: target.id, reservationCode: target.code || null, customerName: target.customer?.name || s.customerName,
            minutes: (Number(target.duration) || 1) * 60, walkIn: false
        });
        if (created && s.walkIn) await cancelWalkIn(created);
        const same = s.rigs.every((rig) => reserved.some((x) => x.id === rig.id));
        if (same) return;
        try {
            await saveReservationEdit(fs, {
                reservation: target, currentRigIds: reserved.map((rig) => rig.id), date: target.date, time: target.time, duration: Number(target.duration) || 1,
                selectedRigs: activeRigs({ includeIds: s.rigs.map((rig) => rig.id) }).filter((rig) => s.rigs.some((x) => x.id === rig.id)),
                paymentMethod: currentPaymentMethod(target), pricing: target.pricing, uid: state.currentUser.uid
            });
        } catch (error) {
            if (error?.code !== 'slot-taken') throw error;
            moved = false;
        }
    }, { error: 'No se pudo vincular.' });
    if (!ok) return;
    logAction('useLink', sessionTarget(s), `${target.code || ''} · ${target.customer?.name || ''}`);
    toast(moved ? `Vinculado a la reserva de ${target.customer?.name || 'el cliente'}.` : `Vinculado, pero ${rigsText(s.rigs)} tiene otra reserva más tarde. Revisala en RESERVAS.`, moved ? 'ok' : 'error', 6000);
    closeModal();
}

/* EDITAR guardó la reserva con otros simuladores: el contador se va con ellos. */
export async function followReservation(reservationId, selectedRigs) {
    const s = state.sessions.find((x) => isRunning(x) && x.reservationId === reservationId);
    const rigs = sessionRigs(selectedRigs);
    if (!s || (rigs.length === s.rigs.length && rigs.every((rig) => s.rigs.some((x) => x.id === rig.id)))) return;
    try {
        await moveSession(fs, { session: s, rigs });
    } catch (error) {
        toastError(error, 'La reserva cambió, pero el contador sigue en el simulador anterior.');
    }
}

const runningOf = (reservationId) => state.allSessions.filter((s) => s.reservationId === reservationId && isRunning(s));

/* Para el aviso antes de borrar o cancelar una reserva. */
export const runningNote = (reservationId) => (runningOf(reservationId).length ? '\nTiene un contador corriendo: también se borra.' : '');

/*
 * `write` borra, cancela o rechaza la reserva; después se borra su contador y
 * el simulador queda libre. Si eso último falla no se deshace nada: un
 * contador sin reserva no se muestra y no impide empezar otro.
 */
export async function closeWithSession(reservationId, write) {
    const running = runningOf(reservationId);
    const result = await write();
    for (const session of running) {
        try {
            await endSession(fs, { session, endedAt: new Date(), voided: true, user: state.currentUser });
            logAction('useVoid', sessionTarget(session), 'Se borró con su reserva');
        } catch (error) {
            console.error('[CONTADORES]', error);
        }
    }
    return result;
}

/* Lo que dice el detalle de una reserva: { label, canStart }. */
export function useOfReservation(r) {
    const s = sessionOf(state.sessions, r.id);
    if (!s) return { label: '', canStart: r.status === 'approved' && r.date === today() && !r.noShow && !state.sessionsError };
    return {
        label: isRunning(s) ? `En uso desde ${timeLabel(startMs(s))}` : `${timeLabel(startMs(s))} a ${timeLabel(endMs(s))} (${spanLabel(usedMinutes(s))})`,
        canStart: false
    };
}

export function setupUse() {
    $$('[data-rig-use]').forEach((box) =>
        box.addEventListener('click', (event) => {
            const at = (selector) => event.target.closest(selector);
            if (at('[data-session]')) openSession(at('[data-session]').dataset.session);
            else if (at('[data-start-reservation]')) openStart({ reservationId: at('[data-start-reservation]').dataset.startReservation });
            else if (at('[data-start-rig]')) openStart({ rigId: at('[data-start-rig]').dataset.startRig });
            else if (at('[data-start-new]')) openStart();
            else if (at('[data-reservation]')) hooks.openReservation(at('[data-reservation]').dataset.reservation);
        })
    );
    $('#runningNow').addEventListener('click', (event) => {
        const button = event.target.closest('[data-session]');
        if (button) openSession(button.dataset.session);
    });
    setInterval(tick, 1000);
    // Para que una reserva pase a EMPEZAR cuando llega su hora.
    setInterval(() => { if (!document.hidden) renderUse(); }, 30_000);
}
