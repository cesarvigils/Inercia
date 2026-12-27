/*
 * RESUMEN: lo primero al entrar. Las reservas de hoy, lo que espera una
 * acción y la plata del mes por día. Usa solo lo que ya llega en vivo: no
 * lee nada más de la base.
 */

import { isCalendarReservation, pendingCount } from './calendar-logic.js';
import { owesPayment } from './cash-logic.js';
import { dailyMoney, expensesOfMonth, expensesTotal, fixedForMonth, monthLabel, monthOf } from './expense-logic.js';
import { TIME_ZONE, fdate, ftime, money, plural } from './format.js';
import { balanceHtml, incomeRowsOf, metric } from './gastos-view.js';
import { esc } from './html-safety.js';
import { mustBuy } from './inventory-logic.js';
import { $, hooks, reservationRigs, state, today } from './panel.js';
import { netTotal } from './refund-logic.js';
import { hm } from './reservation-logic.js';
import { wheelHtml } from './rigs-view.js';

/* Minutos desde medianoche en Honduras. */
function minutesNow() {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
    return hm(parts);
}

const rigNames = (r) => reservationRigs(r).map((rig) => (typeof rig === 'string' ? rig : rig.name || rig.id)).join(', ');

/* La hoja del día: como una hoja de tiempos, una línea por reserva. */
function agendaHtml(list, now) {
    if (!list.length) return '<p class="settings-description">Hoy no hay reservas.</p>';
    return list
        .map((r) => {
            const start = hm(r.time);
            const end = start + (Number(r.duration) || 1) * 60;
            const when = r.noShow || r.status === 'pending' ? '' : now >= end ? 'past' : now >= start ? 'now' : '';
            const [tag, tone] =
                r.status === 'pending' ? ['APROBAR', 'do']
                : r.noShow ? ['NO VINO', '']
                : owesPayment(r) ? [`COBRAR ${money(netTotal(r))}`, 'do']
                : when === 'now' ? ['EN PISTA', 'now']
                : when === 'past' ? ['LISTO', ''] : ['PAGADO', ''];
            return `<button type="button" class="lap ${when}" data-open="${esc(r.id)}">
                <b>${esc(ftime(r.time))}</b>
                <strong>${esc(r.customer?.name || 'Sin nombre')}</strong>
                <span>${esc(rigNames(r))}</span>
                <span class="lap-hours">${esc(Number(r.duration) || 1)} H</span>
                <em class="${tone}">${esc(tag)}</em>
            </button>`;
        })
        .join('');
}

function todoItems() {
    const day = today();
    const pending = pendingCount(state.reservations, day);
    const month = monthOf(day);
    const due = fixedForMonth(state.fixedExpenses, expensesOfMonth(state.expenses, month), month, day).filter((x) => ['late', 'today'].includes(x.state));
    const broken = state.rigs.filter((rig) => rig.status === 'maintenance');
    return [
        pending && [`Aprobar ${plural(pending, 'reserva', 'reservas')}`, '', 'data-pending'],
        state.changeRequests.length && [`Responder ${plural(state.changeRequests.length, 'solicitud', 'solicitudes')}`, '', 'data-go="solicitudes"'],
        ...due.map((x) => [`Pagar ${x.name}`, money(x.amount), 'data-go="gastos"']),
        ...state.inventory.filter(mustBuy).map((x) => [`Comprar ${x.name}`, x.quantity ? `quedan ${x.quantity}` : 'no hay', 'data-go="inventario"']),
        broken.length && [`Arreglar ${broken.map((rig) => rig.name).join(', ')}`, '', 'data-go="rigs"']
    ].filter(Boolean);
}

/*
 * Lo que va sumando el mes: barras = ingresos, línea = gastos. Cuando las
 * barras pasan la línea, el mes ya se pagó solo.
 */
function chartHtml(days, month) {
    const day = today();
    const max = Math.max(1, ...days.map((d) => Math.max(d.incomeSum, d.spentSum)));
    const height = (value) => `${((value / max) * 100).toFixed(2)}%`;
    return `<div class="money-chart" role="group" aria-label="Ingresos y gastos acumulados, ${esc(monthLabel(month).toLowerCase())}">
        <span class="money-max">${money(max)}</span><span class="money-half">${money(Math.round(max / 2))}</span>
        ${days
            .map((d, i) => {
                const future = d.date > day;
                return `<button type="button" class="money-day${d.date === day ? ' today' : ''}" data-day="${esc(d.date)}" tabindex="${d.date === day ? 0 : -1}"${future ? ' disabled' : ''}
                    aria-label="${esc(`${fdate(d.date)}: van ${money(d.incomeSum)} de ingresos y ${money(d.spentSum)} de gastos`)}">
                    <i class="plot">${future ? '' : `<i class="up" style="height:${height(d.incomeSum)}"></i><i class="line" style="bottom:${height(d.spentSum)}"></i>`}</i>
                    <small>${i === 0 || (i + 1) % 5 === 0 ? i + 1 : ''}</small>
                </button>`;
            })
            .join('')}
        </div>`;
}

let chartDays = [];

function showDay(date) {
    const d = chartDays.find((x) => x.date === date);
    if (!d) return;
    $('#moneyDay').innerHTML = `<b>${date === today() ? 'Hasta hoy' : `Hasta el ${esc(fdate(d.date))}`}</b>
        <span><i class="key up"></i>Ingresos <b>${money(d.incomeSum)}</b></span>
        <span><i class="key down"></i>Gastos <b>${money(d.spentSum)}</b></span>
        <span>${date === today() ? 'Hoy' : 'Ese día'} entró <b>${money(d.income)}</b></span>`;
}

/* Quién está en cada simulador en este momento. El volante gira si está ocupado. */
function renderTrack(todays, now) {
    const rigs = state.rigs.filter((rig) => rig.status !== 'disabled');
    const playing = todays.filter((r) => r.status === 'approved' && !r.noShow && now >= hm(r.time) && now < hm(r.time) + (Number(r.duration) || 1) * 60);
    const uses = (r, rig) => reservationRigs(r).some((x) => (typeof x === 'string' ? x : x.id) === rig.id);
    let busy = 0;
    const html = rigs
        .map((rig) => {
            const r = rig.status === 'maintenance' ? null : playing.find((x) => uses(x, rig));
            if (r) busy += 1;
            const text = r ? `${String(r.customer?.name || 'Ocupado').split(' ')[0]}, hasta ${ftime(endTime(r))}` : rig.status === 'maintenance' ? 'Mantenimiento' : 'Libre';
            return `<button type="button" class="track-rig ${r ? 'busy' : rig.status === 'maintenance' ? 'off' : ''}" ${r ? `data-open="${esc(r.id)}"` : 'data-go="reservas"'}>
                ${wheelHtml(rig)}<strong>${esc(rig.name)}</strong><small>${esc(text)}</small></button>`;
        })
        .join('');
    // Solo si cambió: si no, los volantes empezarían de nuevo a cada rato.
    if (html !== lastTrack || !$('#trackRigs').childElementCount) $('#trackRigs').innerHTML = html;
    lastTrack = html;
    const next = todays.find((r) => r.status === 'approved' && !r.noShow && hm(r.time) > now);
    $('#trackText').textContent = [busy ? `${busy} de ${rigs.length} en uso` : 'Nadie en pista', next ? `Próxima: ${ftime(next.time)}, ${next.customer?.name || 'sin nombre'}` : ''].filter(Boolean).join('. ');
}

let lastTrack = '';
const endTime = (r) => {
    const end = hm(r.time) + (Number(r.duration) || 1) * 60;
    return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
};

export function renderSummary() {
    if (!state.currentUser || state.role !== 'admin' || hooks.activeView() !== 'resumen') return;
    if (!state.reservationsLoaded) {
        $('#todayList').innerHTML = $('#todoList').innerHTML = '<p class="settings-description">Cargando…</p>';
        return;
    }
    const day = today();
    const month = monthOf(day);
    const now = minutesNow();
    const todays = state.reservations
        .filter((r) => r.date === day && isCalendarReservation(r))
        .sort((a, b) => String(a.time).localeCompare(String(b.time)));
    const rows = incomeRowsOf(month);
    const income = Math.round(rows.reduce((sum, row) => sum + row.total, 0) * 100) / 100;
    const expenses = expensesOfMonth(state.expenses, month);
    const spent = expensesTotal(expenses);

    $('#summaryMetrics').innerHTML = metric('RESERVAS HOY', todays.length) + balanceHtml(income, spent);
    renderTrack(todays, now);
    $('#todayList').innerHTML = agendaHtml(todays, now);
    const todo = todoItems();
    $('#todoList').innerHTML = todo.length
        ? todo.map(([title, detail, action]) => `<button type="button" class="todo-row" ${action}><span>${esc(title)}</span>${detail ? `<small>${esc(detail)}</small>` : ''}</button>`).join('')
        : '<p class="settings-description">Todo al día.</p>';

    chartDays = dailyMoney(rows, expenses, month);
    $('#moneyTitle').textContent = `${monthLabel(month)}`;
    $('#moneyChart').innerHTML = chartHtml(chartDays, month);
    showDay(day);
}

export function setupSummary() {
    $('#view-resumen').addEventListener('click', (event) => {
        const at = (selector) => event.target.closest(selector);
        if (at('[data-open]')) hooks.openReservation(at('[data-open]').dataset.open);
        else if (at('[data-pending]')) hooks.openPending();
        else if (at('[data-go]')) hooks.showView(at('[data-go]').dataset.go);
        else if (at('[data-day]')) showDay(at('[data-day]').dataset.day);
    });
    const chart = $('#moneyChart');
    for (const type of ['pointerover', 'focusin']) {
        chart.addEventListener(type, (event) => {
            const button = event.target.closest('[data-day]');
            if (button) showDay(button.dataset.day);
        });
    }
    chart.addEventListener('pointerleave', () => showDay(today()));
    chart.addEventListener('keydown', (event) => {
        const by = { ArrowLeft: 'previousElementSibling', ArrowRight: 'nextElementSibling' }[event.key];
        const next = by && event.target.closest('[data-day]')?.[by];
        if (!next?.matches('[data-day]')) return;
        event.preventDefault();
        next.focus();
    });
    // Para que EN PISTA y POR COBRAR cambien con la hora.
    setInterval(() => { if (!document.hidden) renderSummary(); }, 60_000);
}
