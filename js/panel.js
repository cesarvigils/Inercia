/*
 * Lo que comparten todas las vistas del panel: el SDK de Firestore (un solo
 * objeto `fs` que se pasa a cada módulo), el estado en memoria que llenan
 * los listeners de js/admin.js, el modal, el registro de ACTIVIDAD y los
 * helpers de rigs. Cada vista vive en su archivo (js/*-view.js) y usa
 * esto; admin.js solo arranca el panel, escucha Firestore y navega.
 */

import { auth, db } from '../firebase-config.js';
import {
    addDoc,
    collection,
    deleteDoc,
    deleteField,
    doc,
    getDoc,
    getDocs,
    limit,
    onSnapshot,
    orderBy,
    query,
    runTransaction,
    serverTimestamp,
    setDoc,
    Timestamp,
    updateDoc,
    where,
    writeBatch
} from 'firebase/firestore';

import { logEntry } from './admin-insights.js';
import { whatsappUrl, telUrl } from './calendar-logic.js';
import { todayIn } from './format.js';
import { esc } from './html-safety.js';
import { normalizeRigType, rigNumber } from './reservation-logic.js';
import { readPrices } from './settings-logic.js';
import { confirmDialog, closeConfirm, isConfirmOpen } from './ui.js';

export { auth, db };

/*
 * Todas las funciones de Firestore que usa el panel, en un solo objeto.
 * Antes había cinco paquetes distintos (firestore, userDeps, el de PROMOS,
 * el del BOT...) con subconjuntos diferentes; ahora todos reciben este.
 * Los tests le pasan el doble de tests/helpers/fake-firestore.mjs.
 */
export const fs = {
    db,
    addDoc,
    collection,
    deleteDoc,
    deleteField,
    doc,
    getDoc,
    getDocs,
    limit,
    onSnapshot,
    orderBy,
    query,
    runTransaction,
    serverTimestamp,
    setDoc,
    Timestamp,
    updateDoc,
    where,
    writeBatch,
    timestampFromDate: (date) => Timestamp.fromDate(date)
};

export const $ = (selector) => document.querySelector(selector);
export const $$ = (selector) => [...document.querySelectorAll(selector)];

/* Hoy en Honduras, igual que el sitio. */
export const today = () => todayIn();

/*
 * Estado en memoria. Lo llenan los listeners de admin.js; las vistas lo
 * leen. `reservations` y `sales` son la unión de lo que llega en vivo y de
 * los meses anteriores del año que se leen una sola vez (ver admin.js).
 */
export const state = {
    currentUser: null,
    // 'admin' | 'worker' (js/roles.js)
    role: null,
    reservations: [],
    rigs: [],
    sales: [],
    // GASTOS: los de liveStart en adelante, y los recordatorios de cada mes.
    expenses: [],
    fixedExpenses: [],
    expensesLoaded: false,
    expensesError: '',
    inventory: [],
    pcs: [],
    pcPlan: null,
    inventoryLoaded: false,
    inventoryError: '',
    products: [],
    lockdowns: [],
    settings: {},
    changeRequests: [],
    // Contadores de UTILIZACIÓN DE RIGS: los abiertos y los de hoy.
    sessions: [],
    allSessions: [], // también los de reservas borradas o canceladas
    sessionsError: '',
    reservationsLoaded: false,
    liveStart: '',
    // Reservas leídas fuera de los listeners (años anteriores, historial):
    // id -> reserva. Para poder abrirlas en el panel lateral.
    extraReservations: new Map()
};

/*
 * Funciones que una vista le ofrece a otra (abrir una reserva desde
 * USUARIOS, ir a SOLICITUDES desde el detalle...). Las registra cada vista
 * al cargarse; así no hay imports en círculo.
 */
export const hooks = {
    showView: () => {},
    activeView: () => '',
    openReservation: () => {},
    openNewReservation: () => {},
    openPending: () => {},
    openEditReservation: () => {},
    openMarkPaid: () => {},
    openRefund: () => {},
    openStart: () => {},
    onReservationEdited: () => {},
    openUserHistory: () => {},
    onLogged: () => {},
    onReputationChanged: () => {},
    onSettingsChanged: () => {},
    ensureYearArchive: () => null
};

export const findReservation = (id) =>
    state.reservations.find((r) => r.id === id) || state.extraReservations.get(id) || null;

export function rememberReservations(list) {
    for (const reservation of list) state.extraReservations.set(reservation.id, reservation);
}

/* ---------------- preferencias del navegador ---------------- */

export function readPref(key, fallback) {
    try {
        return localStorage.getItem(key) ?? fallback;
    } catch {
        return fallback;
    }
}

export function writePref(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch {
        /* sin storage: el panel funciona igual, solo no recuerda */
    }
}

/* ---------------- modal ---------------- */

/*
 * Un formulario a medio llenar no se pierde por un clic afuera o un Esc:
 * si el admin cambió algo, se pregunta antes de cerrar. La × sí cierra
 * directo (es a propósito).
 */
let modalDirty = false;
let modalOnClose = null;

export function modal(html, { onClose = null } = {}) {
    // Si había otro modal abierto, se cierra "de verdad" (su onClose corre).
    const previous = modalOnClose;
    modalOnClose = null;
    previous?.();
    modalDirty = false;
    modalOnClose = onClose;
    $('#modalContent').innerHTML = html;
    $('#modalBackdrop').hidden = false;
    // La misma ventana sirve para todos: el siguiente no abre ya bajado.
    for (let box = $('#modalContent'); box && box !== document.body; box = box.parentElement) box.scrollTop = 0;
}

export const modalOpen = () => !$('#modalBackdrop').hidden;

export function closeModal() {
    modalDirty = false;
    $('#modalBackdrop').hidden = true;
    $('#modalContent').innerHTML = '';
    const callback = modalOnClose;
    modalOnClose = null;
    callback?.();
}

export async function requestCloseModal() {
    if (!modalOpen()) return;
    if (modalDirty) {
        const answer = await confirmDialog({
            title: '¿DESCARTAR LO QUE ESCRIBISTE?',
            message: 'El formulario tiene cambios sin guardar.',
            confirmLabel: 'DESCARTAR',
            cancelLabel: 'SEGUIR EDITANDO',
            danger: true
        });
        if (!answer) return;
    }
    closeModal();
}

export function setupModal() {
    const content = $('#modalContent');
    const markDirty = (event) => {
        if (event.target.closest('form')) modalDirty = true;
    };
    content.addEventListener('input', markDirty);
    content.addEventListener('change', markDirty);
    $('#modalClose').onclick = closeModal;
    $('#modalBackdrop').addEventListener('click', (event) => {
        if (event.target === $('#modalBackdrop')) requestCloseModal();
    });
}

/* Esc: lo que esté arriba (confirmación, modal, panel lateral). */
export function handleEscape() {
    if (isConfirmOpen()) {
        closeConfirm(false);
        return true;
    }
    if (modalOpen()) {
        requestCloseModal();
        return true;
    }
    return false;
}

/* ---------------- panel lateral ---------------- */

export const drawer = {
    reservationId: null,
    // Qué muestra: 'reservation', 'pending' o 'user'.
    mode: null,
    open(mode = drawer.mode) {
        drawer.mode = mode;
        $('#drawerBackdrop').hidden = false;
        $('#drawer').classList.add('open');
        $('#drawer').scrollTop = 0;
    },
    close() {
        drawer.reservationId = null;
        drawer.mode = null;
        $('#drawer').classList.remove('open');
        $('#drawerBackdrop').hidden = true;
    },
    isOpen: () => $('#drawer').classList.contains('open')
};

/* ---------------- ACTIVIDAD ---------------- */

/*
 * Cada cambio importante deja un registro en adminLog (quién, qué y sobre
 * qué). Si no se puede escribir (reglas viejas, sin conexión) el cambio
 * igual queda hecho: solo se avisa en la consola.
 */
export function logAction(action, target = {}, details = '') {
    if (!state.currentUser) return;
    addDoc(collection(db, 'adminLog'), {
        ...logEntry({ action, admin: state.currentUser, target, details }),
        at: serverTimestamp()
    })
        .then(() => hooks.onLogged())
        .catch((error) => console.warn('[ACTIVIDAD] No se pudo registrar:', error?.code || error));
}

export const reservationTarget = (r) => ({
    type: 'reservation',
    id: r.id,
    label: `${r.code || r.id} · ${r.customer?.name || 'Cliente'}`
});

/* ---------------- CSV ---------------- */

export function downloadCsv(text, filename) {
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------------- rigs ---------------- */

export const reservationRigs = (reservation) => reservation.rigs || reservation.simulators || [];

/* ¿La reserva tiene este rig del calendario? Por id, o (reservas viejas) por tipo + número. */
export function hasRig(reservation, calendarRig) {
    const calendarId = String(calendarRig.id || '');
    const calendarType = normalizeRigType(calendarRig.type);
    const calendarNumber = rigNumber(calendarRig);

    return reservationRigs(reservation).some((reserved) => {
        if (typeof reserved === 'string') return reserved === calendarId;
        const reservedId = String(reserved.id || reserved.rigId || '');
        if (reservedId && calendarId && reservedId === calendarId) return true;
        return normalizeRigType(reserved.type) === calendarType && rigNumber(reserved) === calendarNumber;
    });
}

const byTypeThenNumber = (a, b) => {
    if (a.type !== b.type) return a.type === 'standard' ? -1 : 1;
    return rigNumber(a) - rigNumber(b);
};

/*
 * Rigs con el precio por hora de su tipo (CONFIGURACIÓN), Standard primero.
 * Por defecto sin los desactivados; `includeIds` suma desactivados que
 * igual hay que mostrar (tienen reservas ese día).
 */
export function activeRigs({ includeIds = [] } = {}) {
    const prices = readPrices(state.settings);
    const keep = new Set(includeIds);
    return state.rigs
        .filter((rig) => rig.status !== 'disabled' || keep.has(rig.id))
        .map((rig) => {
            const type = normalizeRigType(rig.type);
            return { ...rig, type, pricePerHour: prices[type] };
        })
        .sort(byTypeThenNumber);
}

/* Los rigs cuyos horarios hay que liberar al cancelar, rechazar o borrar una reserva. */
export function releaseRigIds(reservation) {
    return [
        ...new Set([
            ...state.rigs.filter((rig) => hasRig(reservation, rig)).map((rig) => rig.id),
            ...reservationRigs(reservation)
                .map((x) => (typeof x === 'string' ? x : x.id || x.rigId))
                .filter(Boolean)
        ])
    ];
}

/* ---------------- contacto ---------------- */

export function contactLinksHtml({ phone, email, message = '' }) {
    const wa = whatsappUrl(phone, message);
    const tel = telUrl(phone);
    if (!wa && !tel && !email) return '';
    return `<div class="contact-links">
        ${wa ? `<a class="ghost" href="${esc(wa)}" target="_blank" rel="noopener noreferrer">WHATSAPP</a>` : ''}
        ${tel ? `<a class="ghost" href="${esc(tel)}">LLAMAR</a>` : ''}
        ${email ? `<a class="ghost" href="mailto:${esc(encodeURIComponent(email))}">CORREO</a>` : ''}
    </div>`;
}

/* Fecha local a medianoche como Timestamp (para consultas por createdAt). */
export const localMidnight = (date) => Timestamp.fromDate(new Date(`${date}T00:00`));

export const mergeById = (...lists) => [...new Map(lists.flat().map((x) => [x.id, x])).values()];
