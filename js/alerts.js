/*
 * AVISOS: cuando entra una reserva pendiente o una solicitud de cambio
 * nueva mientras el panel está abierto, suena un aviso corto y (si el
 * navegador lo permite) aparece una notificación, aunque la pestaña no
 * esté a la vista. Se prende y apaga con el botón AVISOS del menú; queda
 * recordado en este navegador.
 *
 * El título de la pestaña cuenta lo que espera respuesta: pendientes de
 * hoy en adelante + solicitudes.
 */

import { fdate, ftime } from './format.js';
import { $, readPref, writePref } from './panel.js';

const PREF = 'admin:alerts';
const BASE_TITLE = 'Simuladores Inercia';

let enabled = readPref(PREF, 'off') === 'on';
let audio = null;
const seen = { pending: null, requests: null };

const canNotify = () => typeof Notification !== 'undefined';

export const alertsOn = () => enabled;

/* Un contador por terminar (js/use-view.js): suena y notifica si AVISOS está prendido. */
export function noticeUse(title, body, onClick) {
    if (!enabled) return;
    beep();
    notify(title, body, onClick);
}

function renderToggle() {
    const button = $('#alertsToggle');
    if (!button) return;
    button.dataset.state = enabled ? 'on' : 'off';
    button.querySelector('span').textContent = enabled ? 'AVISOS: SÍ' : 'AVISOS: NO';
    button.title = enabled
        ? 'Suena y avisa cuando entra una reserva pendiente o una solicitud, y cuando a un contador le quedan 10 minutos. Tocá para apagar.'
        : 'Tocá para que suene y avise cuando entra una reserva pendiente o una solicitud, y cuando a un contador le quedan 10 minutos.';
}

function beep() {
    try {
        audio = audio || new (window.AudioContext || window.webkitAudioContext)();
        if (audio.state === 'suspended') audio.resume();
        const now = audio.currentTime;
        // Dos tonos cortos, suaves.
        [880, 1320].forEach((freq, i) => {
            const osc = audio.createOscillator();
            const gain = audio.createGain();
            osc.type = 'sine';
            osc.frequency.value = freq;
            gain.gain.setValueAtTime(0.0001, now + i * 0.16);
            gain.gain.exponentialRampToValueAtTime(0.18, now + i * 0.16 + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.16 + 0.14);
            osc.connect(gain).connect(audio.destination);
            osc.start(now + i * 0.16);
            osc.stop(now + i * 0.16 + 0.15);
        });
    } catch {
        /* sin audio: queda la notificación */
    }
}

function notify(title, body, onClick) {
    if (!canNotify() || Notification.permission !== 'granted') return;
    try {
        const n = new Notification(title, { body, tag: `inercia-${title}`, renotify: true });
        n.onclick = () => {
            window.focus();
            onClick?.();
            n.close();
        };
    } catch {
        /* algunos navegadores solo notifican desde un service worker */
    }
}

export function setupAlerts() {
    renderToggle();
    $('#alertsToggle')?.addEventListener('click', async () => {
        enabled = !enabled;
        writePref(PREF, enabled ? 'on' : 'off');
        renderToggle();
        if (!enabled) return;
        beep(); // también "desbloquea" el audio, que necesita un clic
        if (canNotify() && Notification.permission === 'default') {
            try {
                await Notification.requestPermission();
            } catch {
                /* sin permiso: solo sonido */
            }
        }
    });
}

/* Al cerrar sesión: la próxima carga no avisa lo que ya estaba. */
export function resetAlerts() {
    seen.pending = null;
    seen.requests = null;
    document.title = BASE_TITLE;
}

/*
 * kind: 'pending' | 'requests'. items: la lista actual (con id). La
 * primera vez solo se anota lo que hay; después, lo que no estaba avisa.
 */
export function noticeItems(kind, items, { onOpen } = {}) {
    const ids = new Set(items.map((x) => x.id));
    const before = seen[kind];
    seen[kind] = ids;
    if (!before || !enabled) return;
    const fresh = items.filter((x) => !before.has(x.id));
    if (!fresh.length) return;
    beep();
    const first = fresh[0];
    if (kind === 'pending') {
        notify(
            fresh.length === 1 ? 'Nueva reserva pendiente' : `${fresh.length} reservas pendientes nuevas`,
            `${first.customer?.name || 'Cliente'} · ${fdate(first.date)} ${ftime(first.time)}${first.code ? ` · ${first.code}` : ''}`,
            () => onOpen?.(first)
        );
    } else {
        notify(
            fresh.length === 1 ? 'Nueva solicitud de cambio' : `${fresh.length} solicitudes nuevas`,
            `${first.customer?.name || 'Cliente'} · ${first.reservationCode || ''}`.trim(),
            () => onOpen?.(first)
        );
    }
}

export function updateTitle(count) {
    document.title = count ? `(${count}) ${BASE_TITLE}` : BASE_TITLE;
}
