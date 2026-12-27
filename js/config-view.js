/*
 * CONFIGURACIÓN: precios, horario de atención, ajustes del bot y bloqueos
 * de horario. Guarda en las claves que lee el sitio público (prices,
 * hours); ver js/settings-logic.js.
 *
 * Cambiar precios u horario pide confirmación mostrando qué cambia (antes
 * → después), y el horario avisa si deja reservas ya hechas afuera.
 */

import { setupBotMessages, showBotMessages } from './bot-messages-view.js';
import { buildBotConfigPayload, readBotConfig } from './bot-panel-logic.js';
import { bookingsOutsideHours, lockdownDates, reservationsInLockdown } from './calendar-logic.js';
import { dayName, fdate, ftime, plural } from './format.js';
import { esc } from './html-safety.js';
import { $, $$, fs, hooks, logAction, state, today } from './panel.js';
import {
    WEEK_DAYS,
    buildHoursPayload,
    buildPricesPayload,
    hoursChanges,
    priceChanges,
    readHours,
    readPrices
} from './settings-logic.js';
import { confirmDialog, toast, toastError, withBusy } from './ui.js';

const ALL_DAY = ['00:00', '23:59'];
const isAllDay = (lock) => lock.start === ALL_DAY[0] && lock.end === ALL_DAY[1];

/* ---------------- precios y horario ---------------- */

function renderHoursForm() {
    const hours = readHours(state.settings);
    $('#hoursTable').innerHTML = WEEK_DAYS.map(([day, label]) => {
        const entry = hours[day];
        return `<div class="hours-row${entry ? '' : ' is-closed'}" data-day="${day}">
            <strong>${label}</strong>
            <label class="check"><input type="checkbox" data-closed ${entry ? '' : 'checked'}>CERRADO</label>
            <input type="time" data-open value="${esc(entry?.[0] || '14:00')}" ${entry ? '' : 'disabled'} aria-label="${label} apertura">
            <input type="time" data-close value="${esc(entry?.[1] || '21:00')}" ${entry ? '' : 'disabled'} aria-label="${label} cierre">
        </div>`;
    }).join('');
    $$('#hoursTable [data-closed]').forEach(
        (box) =>
            (box.onchange = () => {
                const row = box.closest('.hours-row');
                row.classList.toggle('is-closed', box.checked);
                row.querySelectorAll('input[type="time"]').forEach((i) => (i.disabled = box.checked));
            })
    );
}

export function renderSettingsForms() {
    const prices = readPrices(state.settings);
    $('#standardPrice').value = prices.standard;
    $('#premiumPrice').value = prices.premium;
    renderHoursForm();
}

export async function loadSettings() {
    try {
        const s = await fs.getDoc(fs.doc(fs.db, 'settings', 'reservations'));
        state.settings = s.exists() ? s.data() : {};
    } catch (error) {
        toastError(error, 'No se pudo cargar la configuración.');
    }
    renderSettingsForms();
    hooks.onSettingsChanged();
    // Ajustes del bot: solo admin (CONFIGURACIÓN).
    if (state.role === 'admin') loadBotConfig();
}

async function savePrices(e) {
    e.preventDefault();
    const payload = buildPricesPayload({ standard: $('#standardPrice').value, premium: $('#premiumPrice').value });
    if (payload.error) return toast(payload.error, 'error');
    const changes = priceChanges(readPrices(state.settings), payload.prices);
    if (!changes.length) return toast('Los precios no cambiaron.');
    const answer = await confirmDialog({
        title: '¿CAMBIAR LOS PRECIOS?',
        message: `${changes.join('\n')}\nAplica ya en el sitio y en el panel. Las reservas hechas mantienen su precio.`,
        confirmLabel: 'GUARDAR PRECIOS'
    });
    if (!answer) return;
    const ok = await withBusy(
        e.submitter || e.currentTarget.querySelector('button[type="submit"]'),
        'GUARDANDO...',
        () => fs.setDoc(fs.doc(fs.db, 'settings', 'reservations'), { ...payload, updatedAt: fs.serverTimestamp() }, { merge: true }),
        { success: 'Precios guardados. Ya aplican en el sitio.', error: 'No se pudieron guardar los precios.' }
    );
    if (!ok) return;
    state.settings = { ...state.settings, ...payload };
    logAction('settings', { type: 'settings', id: 'prices', label: 'Precios' }, changes.join(' · '));
    hooks.onSettingsChanged();
}

async function saveHours(e) {
    e.preventDefault();
    const rows = $$('#hoursTable .hours-row').map((row) => ({
        day: Number(row.dataset.day),
        closed: row.querySelector('[data-closed]').checked,
        open: row.querySelector('[data-open]').value,
        close: row.querySelector('[data-close]').value
    }));
    const payload = buildHoursPayload(rows);
    if (payload.error) return toast(payload.error, 'error');
    const before = readHours(state.settings);
    const after = readHours({ hours: { ...(state.settings.hours || {}), ...payload.hours } });
    const changes = hoursChanges(before, after);
    if (!changes.length) return toast('El horario no cambió.');
    const outside = bookingsOutsideHours(state.reservations, after, today()).filter(
        (r) => !bookingsOutsideHours([r], before, today()).length
    );
    const outsideText = outside.length
        ? `\n${plural(outside.length, 'reserva ya hecha queda', 'reservas ya hechas quedan')} fuera del horario nuevo (no se cancelan): ${outside
              .slice(0, 4)
              .map((r) => `${fdate(r.date)} ${ftime(r.time)} ${r.customer?.name || r.code || ''}`.trim())
              .join(', ')}${outside.length > 4 ? '…' : ''}.`
        : '';
    const answer = await confirmDialog({
        title: '¿CAMBIAR EL HORARIO?',
        message: `${changes.join('\n')}\nAplica ya en el sitio.${outsideText}`,
        confirmLabel: 'GUARDAR HORARIO',
        danger: outside.length > 0
    });
    if (!answer) return;
    const ok = await withBusy(
        e.submitter || e.currentTarget.querySelector('button[type="submit"]'),
        'GUARDANDO...',
        () => fs.setDoc(fs.doc(fs.db, 'settings', 'reservations'), { ...payload, updatedAt: fs.serverTimestamp() }, { merge: true }),
        { success: 'Horario guardado. Ya aplica en el sitio.', error: 'No se pudo guardar el horario.' }
    );
    if (!ok) return;
    state.settings = { ...state.settings, hours: { ...(state.settings.hours || {}), ...payload.hours } };
    logAction('settings', { type: 'settings', id: 'hours', label: 'Horario de atención' }, changes.join(' · '));
    hooks.onSettingsChanged();
}

/* ---------------- bot de WhatsApp (settings/botConfig) ---------------- */

const botField = (path) => document.querySelector(`#botConfigForm [data-bot="${path}"]`);

function renderBotConfigForm(config) {
    for (const [section, values] of Object.entries(config)) {
        for (const [key, value] of Object.entries(values)) {
            const input = botField(`${section}.${key}`);
            if (!input) continue;
            if (input.type === 'checkbox') input.checked = value;
            else input.value = value;
        }
    }
}

async function loadBotConfig() {
    let raw = {};
    try {
        const snapshot = await fs.getDoc(fs.doc(fs.db, 'settings', 'botConfig'));
        raw = snapshot.exists() ? snapshot.data() : {};
    } catch (error) {
        console.error('[BOT]', error);
        if (error?.code === 'permission-denied') {
            toast('Las reglas de Firestore no dejan leer los ajustes del bot (settings/botConfig).', 'error');
        }
    }
    renderBotConfigForm(readBotConfig(raw));
    showBotMessages(raw.messages);
}

const BOT_SECTIONS = {
    reminders: 'Recordatorio',
    thanks: 'Agradecimiento',
    autoReply: 'Respuestas automáticas',
    pendingNudge: 'Aviso de pendientes',
    tomorrowSummary: 'Resumen de mañana',
    quietHours: 'Horas de silencio',
    selfService: 'Mi reserva / cancelar'
};

async function saveBotConfig(e) {
    e.preventDefault();
    const form = {};
    $$('#botConfigForm [data-bot]').forEach((input) => {
        const [section, key] = input.dataset.bot.split('.');
        form[section] = form[section] || {};
        form[section][key] = input.type === 'checkbox' ? input.checked : input.value;
    });
    const { payload, error } = buildBotConfigPayload(form);
    if (error) return toast(error, 'error');
    const ok = await withBusy(
        e.submitter || e.currentTarget.querySelector('button[type="submit"]'),
        'GUARDANDO...',
        () => fs.setDoc(fs.doc(fs.db, 'settings', 'botConfig'), { ...payload, updatedAt: fs.serverTimestamp() }, { merge: true }),
        { success: 'Ajustes del bot guardados. Ya aplican.', error: 'No se pudieron guardar los ajustes del bot.' }
    );
    if (!ok) return;
    const summary = Object.entries(BOT_SECTIONS)
        .filter(([key]) => payload[key])
        .map(([key, label]) => `${label} ${payload[key].enabled ? 'sí' : 'no'}`)
        .join(' · ');
    logAction('botSettings', { type: 'settings', id: 'botConfig', label: 'Bot de WhatsApp' }, summary);
}

/* ---------------- bloqueos de horario ---------------- */

function lockdownItem(lock) {
    return `<div class="lockdown-item">
        <div class="lockdown-date">
            <strong>${esc(dayName(lock.date))} ${esc(fdate(lock.date))}</strong>
            <span>${isAllDay(lock) ? 'TODO EL DÍA' : `${esc(ftime(lock.start))} — ${esc(ftime(lock.end))}`}</span>
        </div>
        <div class="lockdown-info">${lock.reason ? `<small>${esc(lock.reason)}</small>` : ''}</div>
        <button type="button" class="danger lockdown-delete" data-id="${esc(lock.id)}">ELIMINAR</button>
    </div>`;
}

// Los próximos primero; los que ya pasaron quedan plegados abajo.
export function renderLockdowns() {
    const list = state.lockdowns;
    const upcoming = list.filter((l) => String(l.date || '') >= today());
    const past = list.filter((l) => String(l.date || '') < today()).reverse();

    $('#lockdownList').innerHTML = `
        ${upcoming.length ? upcoming.map(lockdownItem).join('') : '<div class="lockdown-empty">NO HAY BLOQUEOS PROGRAMADOS</div>'}
        ${
            past.length
                ? `<details class="lockdown-past"><summary>${plural(past.length, 'BLOQUEO PASADO', 'BLOQUEOS PASADOS')}</summary>${past
                      .map(lockdownItem)
                      .join('')}</details>`
                : ''
        }
    `;

    $$('.lockdown-delete').forEach((button) => {
        button.onclick = async () => {
            const lock = list.find((l) => l.id === button.dataset.id);
            const answer = await confirmDialog({ title: '¿ELIMINAR ESTE BLOQUEO?', confirmLabel: 'ELIMINAR', danger: true });
            if (!answer) return;
            const ok = await withBusy(button, '...', () => fs.deleteDoc(fs.doc(fs.db, 'availabilityLockdowns', button.dataset.id)), {
                success: 'Bloqueo eliminado.',
                error: 'No se pudo eliminar el bloqueo.'
            });
            if (ok && lock) logAction('lockdownDelete', lockTarget([lock.date], lock), lockLabel(lock));
        };
    });
}

const lockLabel = (lock) => `${isAllDay(lock) ? 'todo el día' : `${ftime(lock.start)}–${ftime(lock.end)}`}${lock.reason ? ` · ${lock.reason}` : ''}`;
const lockTarget = (dates, lock) => ({
    type: 'lockdown',
    id: lock?.id,
    label: dates.length > 1 ? `${fdate(dates[0])} a ${fdate(dates[dates.length - 1])}` : fdate(dates[0])
});

function syncAllDay() {
    const allDay = $('#lockdownAllDay').checked;
    ['#lockdownStart', '#lockdownEnd'].forEach((id) => {
        $(id).disabled = allDay;
        $(id).required = !allDay;
    });
    $('.lockdown-hours').classList.toggle('is-disabled', allDay);
}

function resetLockdownForm() {
    $('#lockdownForm').reset();
    $('#lockdownDate').value = today();
    syncAllDay();
}

async function createLockdown(event) {
    event.preventDefault();
    const submit = event.submitter || event.currentTarget.querySelector('button[type="submit"]');
    const allDay = $('#lockdownAllDay').checked;
    const [start, end] = allDay ? ALL_DAY : [$('#lockdownStart').value, $('#lockdownEnd').value];
    const reason = $('#lockdownReason').value.trim();
    const range = lockdownDates($('#lockdownDate').value, $('#lockdownDateTo').value);

    if (range.error) return toast(range.error, 'error');
    if (!start || !end) return toast('Completá las horas o marcá TODO EL DÍA.', 'error');
    if (end <= start) return toast('La hora final debe ser posterior a la hora inicial.', 'error');
    const { dates } = range;

    // Un bloqueo no cancela las reservas que ya hay: avisar antes.
    const affected = reservationsInLockdown(state.reservations, dates, start, end);
    if (affected.length) {
        const answer = await confirmDialog({
            title: 'YA HAY RESERVAS EN ESE HORARIO',
            message: `${plural(affected.length, 'reserva', 'reservas')} (${affected
                .slice(0, 6)
                .map((r) => `${fdate(r.date)} ${r.customer?.name || r.code}`)
                .join(', ')}${affected.length > 6 ? '…' : ''}) ${affected.length === 1 ? 'no se cancela sola' : 'no se cancelan solas'}. ¿Bloquear igual?`,
            confirmLabel: 'BLOQUEAR IGUAL'
        });
        if (!answer) return;
    } else if (dates.length > 1) {
        const answer = await confirmDialog({
            title: `¿BLOQUEAR ${dates.length} DÍAS?`,
            message: `Del ${fdate(dates[0])} al ${fdate(dates[dates.length - 1])}, ${allDay ? 'todo el día' : `${ftime(start)} a ${ftime(end)}`}. Queda un bloqueo por día (se pueden borrar uno por uno).`,
            confirmLabel: 'BLOQUEAR'
        });
        if (!answer) return;
    }

    const ok = await withBusy(
        submit,
        'BLOQUEANDO...',
        async () => {
            const batch = fs.writeBatch(fs.db);
            for (const date of dates) {
                batch.set(fs.doc(fs.collection(fs.db, 'availabilityLockdowns')), {
                    date,
                    start,
                    end,
                    reason: reason || null,
                    active: true,
                    createdBy: state.currentUser?.uid || null,
                    createdAt: fs.serverTimestamp(),
                    updatedAt: fs.serverTimestamp()
                });
            }
            await batch.commit();
        },
        {
            success: dates.length > 1 ? `${dates.length} días bloqueados.` : 'Horario bloqueado.',
            error: 'No se pudo crear el bloqueo.'
        }
    );
    if (!ok) return;
    logAction('lockdownCreate', lockTarget(dates), lockLabel({ start, end, reason }));
    resetLockdownForm();
}

export function setupConfig() {
    $('#pricingForm').onsubmit = savePrices;
    $('#scheduleForm').onsubmit = saveHours;
    $('#botConfigForm').onsubmit = saveBotConfig;
    setupBotMessages();
    $('#lockdownForm').onsubmit = createLockdown;
    $('#lockdownAllDay').onchange = syncAllDay;
    $('#lockdownDate').value = today();
    syncAllDay();
}

