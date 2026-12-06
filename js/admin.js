import { auth, db } from '../firebase-config.js';

import {
    signInWithEmailAndPassword,
    onAuthStateChanged,
    signOut
} from 'firebase/auth';
import {
    getStorage,
    ref,
    getDownloadURL
} from 'firebase/storage';
import {
    collection,
    doc,
    getDoc,
    getDocs,
    setDoc,
    addDoc,
    updateDoc,
    deleteDoc,
    onSnapshot,
    query,
    where,
    serverTimestamp,
    writeBatch,
    runTransaction,
    Timestamp,
    orderBy,
    limit,
    deleteField
} from 'firebase/firestore';

import {
    canEditReservation,
    currentPaymentMethod,
    dealLabel,
    displayRigName,
    hm,
    hourRangeLabel,
    normalizeRigType,
    paymentOptionsFor,
    quoteReservation,
    rigNumber,
    planCustomerUpdate,
    takenRigIds
} from './reservation-logic.js';

import { freeHoursUsed, monthOf, perksFor } from './membership-perks.js';
import { normalizedPromotions, renderPromos, setPromotions, setupPromos } from './promos-view.js';
import { DAY_SHORT } from './promo-logic.js';
import {
    MANUAL_TIERS,
    PERIOD_UNITS,
    buildGrant,
    buildRevoke,
    expiringSoon,
    membershipState,
    periodLabel
} from './membership-admin.js';
import {
    bulkApprovable,
    describeLog,
    filterLog,
    logEntry,
    occupancyHeatmap,
    reservationsCsv
} from './admin-insights.js';

import {
    isInSalesRange,
    paymentBreakdown,
    paymentLabel,
    saleDescription,
    salesCsv
} from './sales-logic.js';

import {
    createManualReservation,
    saveReservationEdit,
    deleteReservation
} from './reservation-writes.js';

import { esc, safeUrl } from './html-safety.js';
import { currentLabel, replyMessage, requestBlocker, requestTypeLabel, requestedLabel, sortRequests } from './change-request-logic.js';
import { watchBotStatus } from './bot-status.js';
import { createBotPanel } from './bot-panel.js';
import { buildBotConfigPayload, readBotConfig, whatsappChips } from './bot-panel-logic.js';

import { renderRefunds, setupRefunds } from './refunds-view.js';
import {
    MAX_REPUTATION,
    calendarStatus,
    canMarkNoShow,
    filterUserRows,
    loadUserReputation,
    setNoShow
} from './user-reputation.js';

import {
    addDays,
    calendarRowTimes,
    cellPart,
    dayHours,
    daySummary,
    isCalendarReservation,
    isRowClosed,
    lockdownInRow,
    pendingCount,
    reservationWindow,
    reservationsInCell,
    searchReservations,
    telUrl,
    weekDates,
    weekOccupancy,
    whatsappUrl
} from './calendar-logic.js';

import {
    WEEK_DAYS,
    buildHoursPayload,
    buildPricesPayload,
    openHoursCount,
    readHours,
    readPrices
} from './settings-logic.js';

import {
    closeConfirm,
    confirmDialog,
    isConfirmOpen,
    toast,
    toastError,
    withBusy
} from './ui.js';

/*
 * Las funciones de Firestore que usan js/reservation-writes.js, pasadas
 * por parámetro en vez de importadas allá: los tests le pasan el doble en
 * memoria de tests/helpers/fake-firestore.mjs en este mismo lugar.
 */
const firestore = {
    db,
    doc,
    collection,
    runTransaction,
    serverTimestamp,
    deleteField,
    timestampFromDate: (date) => Timestamp.fromDate(date)
};

// DOM helpers
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// DOM references
const storage = getStorage(auth.app);
const loginScreen = $('#loginScreen');
const adminShell = $('#adminShell');
const loginForm = $('#loginForm');
const loginMessage = $('#loginMessage');

// Preferencias por navegador (vista, modo del calendario). Si el storage
// no está disponible el panel funciona igual, solo no recuerda.
function readPref(key, fallback) {
    try {
        return localStorage.getItem(key) ?? fallback;
    } catch {
        return fallback;
    }
}

function writePref(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch {
        /* sin storage */
    }
}

// State
let currentUser = null;
let reservations = [];
let rigs = [];
let sales = [];
let products = [];
let lockdowns = [];
let settings = {};
let range = 'month';
let customRange = { from: '', to: '' };
let archive = { reservations: [], sales: [] };
let calendarMode = readPref('admin:calendarMode', 'day') === 'week' ? 'week' : 'day';
let reservationsLoaded = false;
// Ver listen(): lo que llega de los listeners en vivo y los meses del año
// anteriores a liveStart, que se leen una sola vez y solo si hacen falta.
// `reservations` y `sales` son la unión de los dos.
let liveReservations = [];
let liveSales = [];
let liveStart = '';
let yearArchive = null;
let yearArchiveLoading = null;
let dataGeneration = 0;
let productsModalOpen = false;
let drawerReservationId = null;
let userRows = null;
let usersLoading = false;
let lastSalesRows = [];
let unsubscribers = [];
// memberships/{uid} (USUARIOS): uid -> documento. null = no se pudo leer.
let membershipDocs = null;
let logEntries = null;
let heatReservations = null;
let heatWeeks = 8;
// SOLICITUDES pendientes (changeRequests con status pending, en vivo).
let changeRequests = [];

// Utility functions
const money = (v) => `L ${Number(v || 0).toLocaleString('es-HN', { maximumFractionDigits: 2 })}`;

const today = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/* =========================================================
   TARJETA BOT (tocar el punto de estado del menu)
   ========================================================= */

const botPanel = createBotPanel({
    db,
    fs: { addDoc, collection, deleteField, doc, onSnapshot, serverTimestamp, updateDoc },
    getReservations: () => reservations,
    today,
    userEmail: () => currentUser?.email || '',
    modal,
    toast,
    confirmDialog,
    withBusy
});

document.querySelector('#botStatus').onclick = () => botPanel.open();

const ftime = (v) => {
    if (!v) return 'N/D';
    const [h, m] = String(v).split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
};

const fdate = (v) => (v ? String(v).split('-').reverse().join('/') : 'N/D');

const minutesToTime = (mins) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;

const DAY_NAMES = ['DOMINGO', 'LUNES', 'MARTES', 'MIÉRCOLES', 'JUEVES', 'VIERNES', 'SÁBADO'];
const dayName = (v) => {
    if (!v) return '';
    const [y, m, d] = String(v).split('-').map(Number);
    return DAY_NAMES[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()] || '';
};

const dt = (v) => (v?.toDate ? v.toDate() : v ? new Date(v) : null);

const STATUS_LABELS = {
    pending: 'PENDIENTE',
    approved: 'APROBADA',
    rejected: 'RECHAZADA',
    cancelled: 'CANCELADA',
    payment_pending: 'PAGO PENDIENTE'
};
const statusLabel = (r) =>
    r.noShow === true ? 'NO-SHOW' : STATUS_LABELS[r.status] || String(r.status || 'N/D').toUpperCase();

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/*
 * isTuesday(), los helpers de reservationLocks, los de rigs y el cálculo
 * de totales viven en js/reservation-logic.js; el calendario, la búsqueda
 * y los links de contacto en js/calendar-logic.js; CONFIGURACIÓN en
 * js/settings-logic.js. Están afuera de este archivo porque acá todo toca
 * el DOM y el SDK de Firebase apenas se importa, así que nada de esto se
 * podría ejecutar (ni probar) en Node. Ver tests/.
 */

// Authorization check
async function authorized(u) {
    if (!u) return false;
    const s = await getDoc(doc(db, 'adminUsers', u.uid));
    return s.exists() && s.data().enabled === true;
}

// Login handler
loginForm.onsubmit = async (e) => {
    e.preventDefault();
    const b = e.currentTarget.querySelector('button');
    b.disabled = true;
    b.textContent = 'VERIFICANDO...';
    loginMessage.hidden = true;
    try {
        const c = await signInWithEmailAndPassword(auth, $('#loginEmail').value.trim(), $('#loginPassword').value);
        if (!(await authorized(c.user))) {
            await signOut(auth);
            throw Error('unauthorized');
        }
    } catch (x) {
        loginMessage.textContent =
            x.message === 'unauthorized' ? 'Esta cuenta no tiene acceso al panel.' : 'Correo o contraseña incorrectos.';
        loginMessage.hidden = false;
    } finally {
        b.disabled = false;
        b.textContent = 'INICIAR SESIÓN';
    }
};

$('#logoutBtn').onclick = () => signOut(auth);

onAuthStateChanged(auth, async (u) => {
    if (!u) {
        stopListening();
        currentUser = null;
        // Al cerrar sesión se olvida la lista; el próximo admin la vuelve a leer.
        userRows = null;
        membershipDocs = null;
        logEntries = null;
        heatReservations = null;
        closeDrawer();
        closeModal();
        adminShell.hidden = true;
        loginScreen.hidden = false;
        return;
    }
    if (!(await authorized(u))) {
        await signOut(auth);
        return;
    }
    currentUser = u;
    $('#adminEmail').textContent = u.email || u.uid;
    loginScreen.hidden = true;
    adminShell.hidden = false;
    listen();
    if (activeView() === 'usuarios') loadUsers();
    if (activeView() === 'actividad') loadLog();
    if (activeView() === 'ventas') loadHeatmap();
});

setupRefunds({ currentUser: () => currentUser });

/*
 * ACTIVIDAD: cada cambio importante del panel deja un registro en
 * adminLog (quién, qué y sobre qué). Si no se puede escribir (reglas
 * viejas, sin conexión) el cambio igual queda hecho: solo se avisa en la
 * consola.
 */
function logAction(action, target = {}, details = '') {
    if (!currentUser) return;
    addDoc(collection(db, 'adminLog'), {
        ...logEntry({ action, admin: currentUser, target, details }),
        at: serverTimestamp()
    })
        .then(() => {
            // La lista se vuelve a leer al abrir ACTIVIDAD (o ya, si está abierta).
            logEntries = null;
            if (activeView() === 'actividad') loadLog();
        })
        .catch((error) => console.warn('[ACTIVIDAD] No se pudo registrar:', error?.code || error));
}

const reservationTarget = (r) => ({ type: 'reservation', id: r.id, label: `${r.code || r.id} · ${r.customer?.name || 'Cliente'}` });

setupPromos({
    firestore: { db, collection, doc, addDoc, setDoc, updateDoc, deleteDoc, getDocs, query, where, serverTimestamp },
    getSettings: () => settings,
    setSettings: (patch) => {
        settings = { ...settings, ...patch };
    },
    prices: () => readPrices(settings),
    today: () => today(),
    modal: (html) => modal(html),
    closeModal: () => closeModal(),
    confirmDialog,
    withBusy,
    toast,
    toastError,
    log: logAction
});

/* =========================================================
   NAVEGACIÓN

   La vista abierta queda en la URL (#ventas) y en el navegador, así
   que recargar vuelve a la misma pantalla en vez de a RESERVAS.
   ========================================================= */

const VIEWS = $$('.nav').map((b) => b.dataset.view);

function showView(view, { updateHash = true } = {}) {
    if (!VIEWS.includes(view)) view = 'reservas';
    const button = $(`.nav[data-view="${view}"]`);
    $$('.nav').forEach((x) => x.classList.toggle('active', x === button));
    $$('.view').forEach((x) => x.classList.toggle('active', x.id === `view-${view}`));
    $('#viewTitle').textContent = button.dataset.title;
    writePref('admin:view', view);
    if (updateHash && location.hash !== `#${view}`) history.replaceState(null, '', `#${view}`);
    if (view === 'usuarios' && currentUser && !userRows) loadUsers();
    if (view === 'actividad' && currentUser && !logEntries) loadLog();
    if (view === 'ventas' && currentUser && !heatReservations) loadHeatmap();
    maybeLoadArchive();
}

const activeView = () => $('.nav.active')?.dataset.view;

$$('.nav').forEach((b) => (b.onclick = () => showView(b.dataset.view)));
window.addEventListener('hashchange', () => showView(location.hash.slice(1), { updateHash: false }));
showView(location.hash.slice(1) || readPref('admin:view', 'reservas'));

/* =========================================================
   TECLADO

   Esc cierra lo que esté arriba (confirmación, modal, panel lateral,
   resultados de búsqueda). En RESERVAS, ← y → cambian de día (o de
   semana) cuando no se está escribiendo en un campo.
   ========================================================= */

const drawerOpen = () => $('#drawer').classList.contains('open');
const modalOpen = () => !$('#modalBackdrop').hidden;

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        if (isConfirmOpen()) return closeConfirm(false);
        if (modalOpen()) return closeModal();
        if (drawerOpen()) return closeDrawer();
        $('#resSearchResults').hidden = true;
        return;
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (activeView() !== 'reservas' || isConfirmOpen() || modalOpen() || drawerOpen()) return;
    if (e.target instanceof Element && e.target.closest('input, select, textarea, [contenteditable]')) return;
    e.preventDefault();
    shift(e.key === 'ArrowLeft' ? -1 : 1);
});

/* =========================================================
   CALENDARIO
   ========================================================= */

$('#calendarDate').value = today();
$('#calendarDate').onchange = renderCalendar;

function shift(n) {
    const step = calendarMode === 'week' ? 7 : 1;
    $('#calendarDate').value = addDays($('#calendarDate').value || today(), n * step);
    renderCalendar();
}

$('#prevDay').onclick = () => shift(-1);
$('#nextDay').onclick = () => shift(1);
$('#todayBtn').onclick = () => {
    $('#calendarDate').value = today();
    renderCalendar();
};

function setCalendarMode(mode) {
    calendarMode = mode;
    writePref('admin:calendarMode', mode);
    $$('[data-cal-mode]').forEach((b) => b.classList.toggle('active', b.dataset.calMode === mode));
    renderCalendar();
}

$$('[data-cal-mode]').forEach((b) => {
    b.onclick = () => setCalendarMode(b.dataset.calMode);
    b.classList.toggle('active', b.dataset.calMode === calendarMode);
});

/*
 * Escuchar cambios en Firestore.
 *
 * Cada onSnapshot cobra una lectura por documento al conectarse, y la
 * caché local solo evita releer si el panel se reabre dentro de ~30
 * minutos. Antes reservas y ventas se escuchaban desde el 1 de enero: cada
 * apertura del panel releía el año entero, cada día un poco más, y eso
 * llegó a ~2 millones de lecturas diarias (casi toda la factura de Google
 * Cloud de noviembre 2026).
 *
 * Ahora en vivo solo va lo que usan RESERVAS y los filtros DÍA / SEMANA /
 * MES de VENTAS: desde el inicio del mes o de la semana (lo que sea antes)
 * menos LIVE_MARGIN_DAYS, y todo lo futuro. Los meses anteriores del año
 * se leen UNA vez por carga, con getDocs, solo cuando algo los necesita
 * (ver maybeLoadArchive). El rango PERSONALIZADO sigue leyendo aparte lo
 * que cae antes de liveStart.
 *
 * listen() puede volver a llamarse si alguien cierra sesión y vuelve a
 * entrar sin recargar; stopListening() suelta los listeners anteriores
 * para no duplicarlos (cada duplicado vuelve a leer todo). Los bloqueos
 * de horario también viven acá: antes se escuchaban al cargar la página,
 * antes del login, y si esa primera lectura fallaba por permisos el
 * listener moría y la lista quedaba vacía hasta recargar.
 */
const LIVE_MARGIN_DAYS = 7;

function stopListening() {
    unsubscribers.forEach((unsubscribe) => unsubscribe());
    unsubscribers = [];
    reservationsLoaded = false;
    dataGeneration++;
    liveReservations = [];
    liveSales = [];
    yearArchive = null;
    yearArchiveLoading = null;
    reservations = [];
    sales = [];
}

const yearStartDate = () => `${today().slice(0, 4)}-01-01`;
const localMidnight = (date) => Timestamp.fromDate(new Date(`${date}T00:00`));

function computeLiveStart() {
    const t = today();
    const monthStart = `${t.slice(0, 8)}01`;
    const weekStart = weekDates(t)[0];
    return addDays(monthStart < weekStart ? monthStart : weekStart, -LIVE_MARGIN_DAYS);
}

const mergeById = (...lists) => [...new Map(lists.flat().map((x) => [x.id, x])).values()];

function rebuildData() {
    reservations = mergeById(yearArchive?.reservations || [], liveReservations);
    sales = mergeById(yearArchive?.sales || [], liveSales);
}

function renderReservationData() {
    renderCalendar();
    renderChangeRequests();
    renderSales();
    renderRefunds(reservations);
    renderPendingBadge();
    botPanel.refresh();
}

/*
 * Meses del año en curso anteriores a liveStart: una sola lectura por
 * carga del panel. Devuelve la promesa en curso (o null si no hay nada
 * que leer) para quien necesite esperarla.
 */
function ensureYearArchive() {
    if (yearArchive) return null;
    if (yearArchiveLoading) return yearArchiveLoading;
    if (!currentUser || !liveStart) return null;
    const from = yearStartDate();
    if (liveStart <= from) {
        yearArchive = { reservations: [], sales: [] };
        return null;
    }
    const generation = dataGeneration;
    const until = liveStart;
    yearArchiveLoading = Promise.all([
        getDocs(query(collection(db, 'reservations'), where('date', '>=', from), where('date', '<', until))),
        getDocs(
            query(
                collection(db, 'sales'),
                where('createdAt', '>=', localMidnight(from)),
                where('createdAt', '<', localMidnight(until))
            )
        )
    ])
        .then(([rs, ss]) => {
            if (generation !== dataGeneration) return;
            yearArchive = {
                reservations: rs.docs.map((d) => ({ id: d.id, ...d.data() })),
                sales: ss.docs.map((d) => ({ id: d.id, ...d.data() }))
            };
            yearArchiveLoading = null;
            rebuildData();
            renderReservationData();
            if (searchInput.value.trim().length >= 2) renderSearch();
        })
        .catch((error) => {
            if (generation !== dataGeneration) return;
            yearArchiveLoading = null;
            toastError(error, 'No se pudieron cargar los meses anteriores.');
        });
    return yearArchiveLoading;
}

// Lo que necesita meses anteriores a liveStart: REEMBOLSOS, VENTAS > ESTE
// AÑO, el calendario parado antes de liveStart y el buscador.
function maybeLoadArchive() {
    if (!liveStart || yearArchive || yearArchiveLoading) return;
    const view = activeView();
    const date = $('#calendarDate').value || today();
    const calendarStart = calendarMode === 'week' ? weekDates(date)[0] : date;
    if (
        view === 'reembolsos' ||
        (view === 'ventas' && range === 'year') ||
        (view === 'reservas' && calendarStart < liveStart) ||
        searchInput.value.trim().length >= 2
    ) {
        ensureYearArchive();
    }
}

const listenError = (label) => (error) => {
    console.error(`[${label}]`, error);
    toast(`No se pudo cargar ${label.toLowerCase()}.`, 'error');
};

function listen() {
    stopListening();
    liveStart = computeLiveStart();
    unsubscribers.push(onSnapshot(query(collection(db, 'reservations'), where('date', '>=', liveStart)), (s) => {
        liveReservations = s.docs.map((d) => ({ id: d.id, ...d.data() }));
        reservationsLoaded = true;
        rebuildData();
        renderReservationData();
    }, listenError('RESERVAS')));
    // SOLICITUDES: solo las pendientes (pocas); las resueltas quedan en ACTIVIDAD.
    unsubscribers.push(onSnapshot(query(collection(db, 'changeRequests'), where('status', '==', 'pending')), (s) => {
        changeRequests = sortRequests(s.docs.map((d) => ({ id: d.id, ...d.data() })));
        renderChangeRequests();
    }, listenError('SOLICITUDES')));
    unsubscribers.push(onSnapshot(collection(db, 'rigs'), (s) => {
        rigs = s.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order || 99) - (b.order || 99));
        renderRigs();
        renderCalendar();
    }, listenError('RIGS')));
    unsubscribers.push(onSnapshot(query(collection(db, 'sales'), where('createdAt', '>=', localMidnight(liveStart))), (s) => {
        liveSales = s.docs.map((d) => ({ id: d.id, ...d.data() }));
        rebuildData();
        renderSales();
    }, listenError('VENTAS')));
    // PROMOS: pocas y cambian poco; las usa también el precio de las reservas.
    unsubscribers.push(onSnapshot(collection(db, 'promotions'), (snapshot) => {
        setPromotions(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })));
    }, (error) => {
        console.error('[PROMOS]', error);
        setPromotions([], error);
    }));
    unsubscribers.push(onSnapshot(collection(db, 'products'), (snapshot) => {
        products = snapshot.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
        if (productsModalOpen) renderProductsModal();
    }, listenError('PRODUCTOS')));
    unsubscribers.push(onSnapshot(query(collection(db, 'availabilityLockdowns'), orderBy('date', 'asc')), (snapshot) => {
        lockdowns = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderLockdowns();
        renderCalendar();
    }, listenError('BLOQUEOS')));
    unsubscribers.push(watchBotStatus($('#botStatus'), (onData, onError) => onSnapshot(
        doc(db, 'settings', 'botStatus'),
        (snapshot) => onData(snapshot.exists() ? snapshot.data() : null),
        (error) => { console.error('[BOT]', error); onError(error); }
    ), (data) => botPanel.update(data)));
    loadSettings();
    maybeLoadArchive();
}

/*
 * Rigs visibles en el calendario y en los formularios. El precio por hora
 * sale de CONFIGURACIÓN (settings/reservations.prices, por tipo), igual que
 * en el sitio público: antes cada rig tenía su propio PRECIO/H que el sitio
 * ignoraba, así que una reserva hecha desde el panel podía cobrar distinto
 * que la misma reserva hecha en la web.
 */
function activeRigs() {
    const prices = readPrices(settings);
    return rigs
        .filter((rig) => rig.status !== 'disabled')
        .map((rig) => {
            const type = normalizeRigType(rig.type);
            return { ...rig, type, pricePerHour: prices[type] };
        })
        .sort((a, b) => {
            // Standard siempre primero.
            if (a.type !== b.type) return a.type === 'standard' ? -1 : 1;
            return rigNumber(a) - rigNumber(b);
        });
}

function rr(reservation) {
    return reservation.rigs || reservation.simulators || [];
}

function hasRig(reservation, calendarRig) {
    const calendarId = String(calendarRig.id || '');
    const calendarType = normalizeRigType(calendarRig.type);
    const calendarNumber = rigNumber(calendarRig);

    return rr(reservation).some((reserved) => {
        // Las reservas nuevas guardan el ID real del rig.
        if (typeof reserved === 'string') return reserved === calendarId;

        const reservedId = String(reserved.id || reserved.rigId || '');
        if (reservedId && calendarId && reservedId === calendarId) return true;

        // Reservas viejas: tipo + número.
        return normalizeRigType(reserved.type) === calendarType && rigNumber(reserved) === calendarNumber;
    });
}

function renderCalendar() {
    const el = $('#reservationCalendar');
    if (!reservationsLoaded) {
        el.innerHTML = '<div class="calendar-loading">CARGANDO RESERVAS...</div>';
        return;
    }
    const date = $('#calendarDate').value || today();
    maybeLoadArchive();
    const calendarStart = calendarMode === 'week' ? weekDates(date)[0] : date;
    if (yearArchiveLoading && calendarStart < liveStart) {
        el.innerHTML = '<div class="calendar-loading">CARGANDO MESES ANTERIORES...</div>';
        return;
    }
    $('#todayBtn').classList.toggle(
        'active',
        calendarMode === 'day' ? date === today() : weekDates(date).includes(today())
    );
    if (calendarMode === 'week') renderWeek(date);
    else renderDay(date);
}

/*
 * Vista DÍA. Cada reserva ocupa todas las filas de su duración (antes
 * solo la de inicio), la primera muestra nombre y código, las celdas
 * vacías crean una reserva con ese simulador y hora, y si dos reservas
 * caen en la misma celda se muestran las dos en rojo.
 */
function renderDay(date) {
    const el = $('#reservationCalendar');
    const rs = activeRigs();
    const hours = readHours(settings);
    const list = reservations.filter((r) => r.date === date);

    renderDaySummary(date, rs.length, dayHours(hours, date));

    el.classList.remove('week');
    el.style.setProperty('--rig-count', Math.max(rs.length, 1));

    let h = `<div class="cal-head"><div class="cell">HORA</div>${rs
        .map((r) => `<div class="cell">${esc(displayRigName(r))}</div>`)
        .join('')}</div>`;

    for (const t of calendarRowTimes()) {
        const closed = isRowClosed(hours, date, t);
        const lock = lockdownInRow(lockdowns, date, t);
        const rowClass = ['cal-row', closed ? 'closed' : '', lock ? 'locked' : ''].filter(Boolean).join(' ');
        const timeCell = `<div class="cell time">${hourRangeLabel(t)}${
            lock ? `<small class="lock-tag" title="${esc(lock.reason || 'Bloqueado')}">BLOQUEADO</small>` : ''
        }</div>`;

        h += `<div class="${rowClass}">${timeCell}${rs
            .map((rig) => {
                const inCell = reservationsInCell(list, rig, t, hasRig);
                if (!inCell.length) {
                    const label = `Nueva reserva: ${displayRigName(rig)} · ${hourRangeLabel(t)}`;
                    return `<div class="cell"><button class="slot" data-slot-rig="${esc(rig.id)}" data-slot-time="${t}" title="${esc(label)}" aria-label="${esc(label)}">+</button></div>`;
                }
                const clash = inCell.length > 1;
                return `<div class="cell has-booking${clash ? ' clash' : ''}"${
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

function bookingHtml(r, t, clash) {
    const part = cellPart(r, t);
    const name = r.customer?.name || 'Sin nombre';
    const title = `${name} · ${r.code || r.id} · ${ftime(r.time)} · ${r.duration || 1} H · ${statusLabel(r)}`;
    const label =
        part === 'start' || part === 'single' || clash
            ? `<strong>${esc(name)}</strong><small>${esc(r.code || '')}${Number(r.duration) > 1 ? ` · ${esc(r.duration)} H` : ''}</small>`
            : '';
    return `<button class="booking ${esc(calendarStatus(r))} ${part}" data-r="${esc(r.id)}" title="${esc(title)}">${label}</button>`;
}

function renderDaySummary(date, rigCount, open) {
    const s = daySummary(reservations, date, rigCount, openHoursCount(open));
    $('#daySummary').innerHTML = `
        <div class="metric"><span>${esc(dayName(date))} ${esc(fdate(date))}</span><strong>${s.total}</strong><small>${
            open ? `ABIERTO ${esc(ftime(open[0]))} – ${esc(ftime(open[1]))}` : 'CERRADO EN EL SITIO'
        }</small></div>
        <div class="metric"><span>PENDIENTES</span><strong class="${s.pending ? 'warn' : ''}">${s.pending}</strong><small>${money(s.pendingIncome)} POR CONFIRMAR</small></div>
        <div class="metric"><span>APROBADAS</span><strong>${s.approved}</strong><small>${money(s.income)}</small></div>
        <div class="metric"><span>OCUPACIÓN</span><strong>${s.occupancy}%</strong><small>DE LAS HORAS ABIERTAS</small></div>`;
}

/*
 * Vista SEMANA: cuántos simuladores hay ocupados por día y hora (más
 * naranja = más lleno; el punto indica pendientes). Tocar un día abre su
 * vista DÍA.
 */
function renderWeek(date) {
    const el = $('#reservationCalendar');
    const rs = activeRigs();
    const hours = readHours(settings);
    const dates = weekDates(date);
    const times = calendarRowTimes();
    const grid = weekOccupancy(reservations, dates, times, rs, hasRig);

    renderWeekSummary(dates, rs.length, hours);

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
                const lock = lockdownInRow(lockdowns, d, t);
                const ratio = rs.length ? busy / rs.length : 0;
                const title = `${dayName(d)} ${fdate(d)} · ${hourRangeLabel(t)}: ${busy} de ${rs.length} ocupados${lock ? ' · BLOQUEADO' : ''}`;
                return `<div class="cell week-cell${closed ? ' closed' : ''}${lock ? ' locked' : ''}" style="--fill:${ratio.toFixed(2)}"><button data-day="${d}" title="${esc(title)}">${
                    busy ? `${busy}/${rs.length}` : ''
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
    const totals = dates.map((d) => daySummary(reservations, d, rigCount, openHoursCount(dayHours(hours, d))));
    const sum = (k) => totals.reduce((a, b) => a + b[k], 0);
    const openDays = totals.filter((_, i) => dayHours(hours, dates[i]));
    const occupancy = openDays.length ? Math.round(openDays.reduce((a, b) => a + b.occupancy, 0) / openDays.length) : 0;
    $('#daySummary').innerHTML = `
        <div class="metric"><span>SEMANA ${esc(fdate(dates[0]).slice(0, 5))} – ${esc(fdate(dates[6]).slice(0, 5))}</span><strong>${sum('total')}</strong><small>RESERVAS</small></div>
        <div class="metric"><span>PENDIENTES</span><strong class="${sum('pending') ? 'warn' : ''}">${sum('pending')}</strong><small>${money(sum('pendingIncome'))} POR CONFIRMAR</small></div>
        <div class="metric"><span>APROBADAS</span><strong>${sum('approved')}</strong><small>${money(sum('income'))}</small></div>
        <div class="metric"><span>OCUPACIÓN PROMEDIO</span><strong>${occupancy}%</strong><small>DÍAS ABIERTOS</small></div>`;
}

// Número de reservas pendientes (de hoy en adelante) en el menú.
function renderPendingBadge() {
    const n = pendingCount(reservations, today());
    const badge = $('#pendingBadge');
    badge.textContent = n;
    badge.hidden = n === 0;
    badge.title = `${plural(n, 'reserva pendiente', 'reservas pendientes')}`;
    document.title = n ? `(${n}) Simuladores Inercia` : 'Simuladores Inercia';
    renderApproveAll();
}

/*
 * APROBAR PENDIENTES: las pendientes de hoy en adelante, menos las de
 * transferencia (esas tienen comprobante y se revisan una por una).
 */
const pendingFromToday = () => reservations.filter((r) => r.status === 'pending' && String(r.date || '') >= today());
const approvableNow = () => bulkApprovable(pendingFromToday());

function renderApproveAll() {
    const n = approvableNow().length;
    const button = $('#approveAllBtn');
    button.hidden = n === 0;
    button.textContent = `APROBAR PENDIENTES (${n})`;
    button.title = 'Aprueba las pendientes de hoy en adelante, menos las de transferencia.';
}

$('#approveAllBtn').onclick = async (e) => {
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
                const batch = writeBatch(db);
                for (const r of list.slice(i, i + 400)) {
                    batch.update(doc(db, 'reservations', r.id), {
                        status: 'approved',
                        'confirmation.status': 'approved',
                        'confirmation.approvedAt': serverTimestamp(),
                        'confirmation.approvedBy': currentUser.uid,
                        updatedAt: serverTimestamp()
                    });
                }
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
};

/* EXPORTAR: CSV de las reservas de un rango (todos los estados). */
function downloadCsv(text, filename) {
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

$('#exportReservationsBtn').onclick = () => {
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
                const snap = await getDocs(
                    query(collection(db, 'reservations'), where('date', '>=', from), where('date', '<=', to))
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
};

/* =========================================================
   BÚSQUEDA DE RESERVAS
   ========================================================= */

const searchInput = $('#resSearch');
const searchResults = $('#resSearchResults');
let searchMatches = [];

function renderSearch() {
    if (searchInput.value.trim().length < 2) {
        searchMatches = [];
        searchResults.hidden = true;
        return;
    }
    maybeLoadArchive();
    searchMatches = searchReservations(reservations, searchInput.value, { today: today() });
    searchResults.hidden = false;
    searchResults.innerHTML = searchMatches.length
        ? searchMatches
              .map(
                  (r, i) => `<button type="button" class="search-hit" data-hit="${i}">
                    <i class="dot ${esc(calendarStatus(r))}"></i>
                    <span><strong>${esc(r.customer?.name || 'Sin nombre')}</strong><small>${esc(r.code || r.id)} · ${esc(fdate(r.date))} ${esc(ftime(r.time))} · ${esc(statusLabel(r))}</small></span>
                </button>`
              )
              .join('')
        : `<div class="search-empty">${yearArchiveLoading ? 'Buscando en meses anteriores...' : 'Sin resultados este año.'}</div>`;
    $$('[data-hit]').forEach((b) => (b.onclick = () => pickSearch(searchMatches[Number(b.dataset.hit)])));
}

function pickSearch(r) {
    if (!r) return;
    searchResults.hidden = true;
    searchInput.value = '';
    searchInput.blur();
    $('#calendarDate').value = r.date;
    if (calendarMode !== 'day') setCalendarMode('day');
    else renderCalendar();
    openReservation(r.id);
}

searchInput.oninput = renderSearch;
searchInput.onfocus = renderSearch;
searchInput.onkeydown = (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        pickSearch(searchMatches[0]);
    }
};
document.addEventListener('click', (e) => {
    if (!e.target.closest('.res-search')) searchResults.hidden = true;
});

/* =========================================================
   DETALLE DE RESERVA
   ========================================================= */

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

    // Compatibilidad con reservas viejas
    return r.payment?.receiptUrl || r.payment?.proofUrl || r.confirmation?.receiptUrl || r.receiptUrl || '';
}

function contactLinksHtml({ phone, email, message = '' }) {
    const wa = whatsappUrl(phone, message);
    const tel = telUrl(phone);
    if (!wa && !tel && !email) return '';
    return `<div class="contact-links">
        ${wa ? `<a class="ghost" href="${esc(wa)}" target="_blank" rel="noopener noreferrer">WHATSAPP</a>` : ''}
        ${tel ? `<a class="ghost" href="${esc(tel)}">LLAMAR</a>` : ''}
        ${email ? `<a class="ghost" href="mailto:${esc(encodeURIComponent(email))}">CORREO</a>` : ''}
    </div>`;
}

function openDrawer() {
    $('#drawerBackdrop').hidden = false;
    $('#drawer').classList.add('open');
    $('#drawer').scrollTop = 0;
}

async function openReservation(id) {
    const r = reservations.find((x) => x.id === id);
    if (!r) {
        console.error('[ADMIN] Reserva no encontrada:', id);
        toast('No se encontró la reserva.', 'error');
        return;
    }
    drawerReservationId = id;

    const c = r.customer || {};
    const phone = c.phone || c.phoneNumber;
    const names =
        rr(r)
            .map((x) => (typeof x === 'string' ? x : x.name || `${x.type || 'Rig'} ${x.order ?? x.number ?? ''}`))
            .join(', ') || 'N/D';
    const [, endMinutes] = r.time ? reservationWindow(r) : [0, 0];
    const rejectionReason = r.confirmation?.rejectionReason;
    const message = r.code
        ? `Hola ${c.name || ''}, te escribimos de Simuladores Inercia sobre tu reserva ${r.code} del ${fdate(r.date)} a las ${ftime(r.time)}.`.replace(/\s+/g, ' ')
        : '';

    $('#reservationDetail').innerHTML = `
        <span class="eyebrow">RESERVA ${esc(r.code || '')}</span>
        <h2>${esc(c.name || 'Sin nombre')}</h2>
        ${r.noShow === true ? '<div class="noshow-banner">NO-SHOW: EL CLIENTE NO LLEGÓ</div>' : ''}
        <div class="status-pill ${esc(calendarStatus(r))}">${esc(statusLabel(r))}</div>
        ${rejectionReason ? `<p class="rejection-reason"><span>MOTIVO DEL RECHAZO</span>${esc(rejectionReason)}</p>` : ''}
        ${r.changeRequest?.status === 'pending' ? `<p class="change-request-banner"><span>EL CLIENTE PIDE</span>${esc(requestedLabel(r.changeRequest))} · <button type="button" class="link-btn" id="goToRequests">VER EN SOLICITUDES</button></p>` : ''}
        <div class="detail-grid">
            ${[
                ['CÓDIGO', r.code],
                ['CLIENTE', c.name],
                ['TELÉFONO', phone],
                ['CORREO', c.email],
                ['FECHA', r.date ? `${dayName(r.date)} ${fdate(r.date)}` : ''],
                ['HORA', r.time ? `${ftime(r.time)} – ${ftime(minutesToTime(endMinutes))}` : ''],
                ['DURACIÓN', `${r.duration || 1} H`],
                ['TOTAL', money(r.pricing?.total ?? r.total)],
                ['PAGO', paymentLabel(r.payment)],
                ['RIGS', names]
            ]
                .map((x) => `<div class="detail"><span>${x[0]}</span><strong>${esc(x[1] || 'N/D')}</strong></div>`)
                .join('')}
        </div>
        ${whatsappChipsHtml(r)}
        ${contactLinksHtml({ phone, email: c.email, message })}
        <div class="receipt" id="receiptBox">CARGANDO COMPROBANTE...</div>
        <div class="actions delete-row"><button id="deleteReservation" class="danger">ELIMINAR RESERVA</button></div>
        ${
            /*
             * EDITAR queda disponible en pending Y approved: una reserva
             * de PayPal (que se aprueba sola) puede necesitar la misma
             * corrección que una pendiente. RECHAZAR/APROBAR siguen siendo
             * solo para pending. Una rejected no se puede editar.
             */
            canEditReservation(r.status)
                ? `<div class="actions">
                    <button id="editReservation" class="ghost">EDITAR</button>
                    ${
                        r.status === 'pending'
                            ? '<button id="reject" class="danger">RECHAZAR</button><button id="approve" class="primary">APROBAR</button>'
                            : ''
                    }
                    ${noShowButton(r)}
                </div>`
                : ''
        }
    `;

    openDrawer();

    $('#approve')?.addEventListener('click', (e) => approve(r, e.currentTarget));
    $('#reject')?.addEventListener('click', (e) => reject(r, e.currentTarget));
    $('#editReservation')?.addEventListener('click', () => openEditReservation(r));
    $('#noShowBtn')?.addEventListener('click', (e) => toggleNoShow(r, e.currentTarget));
    $('#deleteReservation')?.addEventListener('click', (e) => removeReservation(r, e.currentTarget));
    $('#goToRequests')?.addEventListener('click', () => {
        closeDrawer();
        showView('solicitudes');
    });

    // El comprobante se carga con el panel ya abierto: getDownloadURL puede
    // tardar, y antes el panel no aparecía hasta que respondía.
    const url = safeUrl(await receipt(r));
    const box = $('#receiptBox');
    if (!box || drawerReservationId !== id) return;
    box.innerHTML = url
        ? `${
              r.paymentProof?.contentType?.startsWith('image/') ? `<img src="${esc(url)}" alt="Comprobante de pago">` : ''
          }<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">VER COMPROBANTE COMPLETO</a>`
        : 'SIN COMPROBANTE ADJUNTO';
}

/*
 * ELIMINAR: libera sus horarios y la borra. Si las reglas de Firestore no
 * permiten borrar reservas, la deja CANCELADA (el horario queda libre
 * igual) y lo avisa.
 */
async function removeReservation(r, button) {
    const answer = await confirmDialog({
        title: '¿ELIMINAR RESERVA?',
        message: `${r.code || ''} · ${r.customer?.name || 'Cliente'} · ${fdate(r.date)} ${ftime(r.time)}. Se libera el horario para volver a reservarlo. No se puede deshacer.`,
        confirmLabel: 'ELIMINAR',
        danger: true
    });
    if (!answer) return;

    const rigIds = [...new Set([
        ...rigs.filter((rig) => hasRig(r, rig)).map((rig) => rig.id),
        ...rr(r).map((x) => (typeof x === 'string' ? x : x.id || x.rigId)).filter(Boolean)
    ])];
    const input = { reservation: r, rigIds, uid: auth.currentUser.uid };

    if (button) {
        button.disabled = true;
        button.textContent = 'ELIMINANDO...';
    }

    try {
        try {
            await deleteReservation(firestore, { ...input, mode: 'delete' });
            toast(`Reserva ${r.code || ''} eliminada. El horario quedó libre.`, 'ok');
            logAction('delete', reservationTarget(r), `${fdate(r.date)} ${ftime(r.time)}`);
        } catch (error) {
            if (error?.code !== 'permission-denied') throw error;
            await deleteReservation(firestore, { ...input, mode: 'cancel' });
            logAction('delete', reservationTarget(r), 'Cancelada (las reglas no dejan borrarla)');
            toast(`Reserva ${r.code || ''} cancelada y horario liberado. (Las reglas de Firestore no permiten borrarla del todo.)`, 'ok', 6000);
        }
        closeDrawer();
    } catch (error) {
        toastError(error, 'No se pudo eliminar la reserva.');
        if (button?.isConnected) {
            button.disabled = false;
            button.textContent = 'ELIMINAR RESERVA';
        }
    }
}

// Que le mando el bot de WhatsApp al cliente (pasa el mouse para ver el detalle).
function whatsappChipsHtml(r) {
    const chips = whatsappChips(r);
    const icon = (state) => (state === 'sent' ? '✓' : state === 'failed' ? '✕' : '…');
    return `<div class="wa-status">
        <span>WHATSAPP AL CLIENTE</span>
        <div class="wa-chips">${
            chips.length
                ? chips
                      .map((chip) => `<b class="wa-chip ${esc(chip.state)}" title="${esc(chip.title)}">${icon(chip.state)} ${esc(chip.label)}</b>`)
                      .join('')
                : '<em>Todavía no se le mandó nada.</em>'
        }</div>
        ${chips.some((chip) => chip.state === 'failed') ? '<small>Para reintentar: tocá el punto de BOT en el menú, sección MENSAJES FALLIDOS.</small>' : ''}
    </div>`;
}

function closeDrawer() {
    drawerReservationId = null;
    $('#drawer').classList.remove('open');
    $('#drawerBackdrop').hidden = true;
}

$('#drawerClose').onclick = closeDrawer;
$('#drawerBackdrop').onclick = closeDrawer;

async function approve(r, button) {
    const ok = await withBusy(
        button,
        'APROBANDO...',
        () =>
            updateDoc(doc(db, 'reservations', r.id), {
                status: 'approved',
                'confirmation.status': 'approved',
                'confirmation.approvedAt': serverTimestamp(),
                'confirmation.approvedBy': currentUser.uid,
                updatedAt: serverTimestamp()
            }),
        { success: `Reserva ${r.code || ''} aprobada.`, error: 'No se pudo aprobar la reserva.' }
    );
    if (ok) {
        logAction('approve', reservationTarget(r));
        closeDrawer();
    }
}

// RECHAZAR pide confirmación y un motivo opcional, que queda guardado en
// confirmation.rejectionReason y se ve en el detalle y en el historial.
async function reject(r, button) {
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
        async () => {
            const q = await getDocs(query(collection(db, 'reservationLocks'), where('reservationId', '==', r.id)));
            const b = writeBatch(db);
            b.update(doc(db, 'reservations', r.id), {
                status: 'rejected',
                'confirmation.status': 'rejected',
                'confirmation.rejectedAt': serverTimestamp(),
                'confirmation.rejectedBy': currentUser.uid,
                'confirmation.rejectionReason': answer.reason || null,
                updatedAt: serverTimestamp()
            });
            q.forEach((x) => b.delete(x.ref));
            await b.commit();
        },
        { success: `Reserva ${r.code || ''} rechazada.`, error: 'No se pudo rechazar la reserva.' }
    );
    if (ok) {
        logAction('reject', reservationTarget(r), answer.reason || '');
        userRows = null;
        closeDrawer();
    }
}

/* =========================================================
   FORMULARIO DE RESERVA (NUEVA / EDITAR)
   ========================================================= */

const timeOptionsHtml = (selected) =>
    calendarRowTimes()
        .map((value) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${ftime(value)}</option>`)
        .join('');

const durationOptionsHtml = (selected = 1) =>
    [1, 2, 3, 4]
        .map((h) => `<option value="${h}" ${Number(selected) === h ? 'selected' : ''}>${h} HORA${h > 1 ? 'S' : ''}</option>`)
        .join('');

const rigOptionsHtml = (availableRigs, name, checkedIds) =>
    availableRigs
        .map(
            (rig) => `<label class="admin-rig-option">
                <input type="checkbox" name="${name}" value="${esc(rig.id)}" ${checkedIds.has(rig.id) ? 'checked' : ''}>
                <span>${esc(displayRigName(rig))}</span>
                <small class="taken-label">OCUPADO</small>
            </label>`
        )
        .join('');

/*
 * Total y simuladores ocupados en vivo, compartido por NUEVA RESERVA y
 * EDITAR: los rigs que otra reserva ya tiene en esa fecha/hora/duración
 * quedan en gris y no se pueden marcar (antes NUEVA RESERVA no lo hacía y
 * solo avisaba al guardar). También avisa si el horario cae en un día
 * cerrado, fuera de horario o en un bloqueo, sin impedirlo: el admin
 * puede abrir a mano.
 */
function wireReservationForm({ prefix, availableRigs, reservation = null, currentRigIds = new Set(), pricingContext = {} }) {
    const field = (k) => $(`#${prefix}${k}`);
    const rigInputs = () => $$(`input[name="${prefix}Rig"]`);

    /*
     * El precio sale de quoteReservation() (js/reservation-logic.js), con el
     * mismo motor que el sitio: martes, promociones y membresía, una sola
     * oferta. Al editar, si no cambió nada que mueva el precio, queda el
     * guardado (no se pierde el descuento de la membresía ni el código).
     * pricingContext.membership lo llena openEditReservation cuando termina
     * de leer la membresía del cliente.
     */
    function calculate() {
        const result = quoteReservation({
            rigs: availableRigs,
            selectedIds: rigInputs()
                .filter((i) => i.checked)
                .map((i) => i.value),
            duration: field('Duration').value,
            date: field('Date').value,
            time: field('Time').value,
            prices: readPrices(settings),
            promotions: normalizedPromotions(),
            tuesday: settings.tuesdayPromotion !== false,
            membership: pricingContext.membership || null,
            original: reservation
        });
        const label = dealLabel(result.pricing);
        field('Total').textContent = label ? `${money(result.pricing.total)} (${label})` : money(result.pricing.total);
        const note = field('PriceNote');
        if (note) {
            note.textContent = result.kept
                ? 'Mismo precio de antes: no cambiaste fecha, hora, duración ni simuladores.'
                : pricingContext.note || '';
            note.hidden = !note.textContent;
        }
        return result;
    }

    function warnings(date, time, duration) {
        const out = [];
        if (!date) return out;
        if (date < today()) out.push('La fecha ya pasó.');
        const hours = readHours(settings);
        if (!dayHours(hours, date)) {
            out.push(`El sitio tiene los ${dayName(date).toLowerCase()} cerrados.`);
            return out;
        }
        const start = hm(time);
        const rows = Array.from({ length: Number(duration) || 1 }, (_, i) => minutesToTime(start + i * 60));
        if (rows.some((t) => isRowClosed(hours, date, t))) out.push('Parte del horario cae fuera del horario de atención.');
        const lock = rows.map((t) => lockdownInRow(lockdowns, date, t)).find(Boolean);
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
            reservations,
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
 * Para EDITAR: el nivel de membresía con el que se recalcula y cuántas horas
 * gratis le quedan en el mes de la reserva SIN contar esta (nunca se dan más
 * de las que tiene).
 *   - Si la reserva se cobró con la membresía, se respeta ese nivel.
 *   - Si no, la membresía vigente: la dada en el panel trae su nivel; la de
 *     PayPal no lo guarda, así que se toma el de su última reserva con
 *     membresía (si no hay, va sin beneficios).
 */
async function loadMemberContext(r) {
    const [membershipSnap, ownSnap] = await Promise.all([
        getDoc(doc(db, 'memberships', r.uid)).catch((error) => {
            if (error?.code === 'permission-denied') return null;
            throw error;
        }),
        getDocs(query(collection(db, 'reservations'), where('uid', '==', r.uid)))
    ]);
    const own = ownSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const state = membershipState(membershipSnap?.exists() ? membershipSnap.data() : null);

    let tier = r.pricing?.appliedDeal?.kind === 'membership' ? r.pricing.membershipTier : null;
    if (!tier && state.active) {
        tier =
            state.source === 'manual'
                ? state.tier
                : own
                      .filter((x) => x.pricing?.membershipTier)
                      .sort((a, b) => String(b.date).localeCompare(String(a.date)))[0]?.pricing.membershipTier || null;
    }

    const perks = perksFor(tier);
    if (!perks) return { membership: null, note: '' };

    // El mes puede cambiar si se mueve la fecha: se cuenta al calcular.
    return {
        note: '',
        get membership() {
            const date = $('#erDate')?.value || r.date;
            const used = freeHoursUsed(own, monthOf(date), { exceptId: r.id });
            return { tier, freeHoursLeft: Math.max(0, perks.freeHoursPerMonth - used) };
        }
    };
}

/*
 * options.prefill: { date, time } para abrir con otra fecha / hora (la que
 * pidió el cliente en SOLICITUDES). options.onSaved corre después de
 * guardar bien.
 */
function openEditReservation(r, { prefill = null, onSaved = null } = {}) {
    const availableRigs = activeRigs();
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

    const pricingContext = { membership: null, note: '' };
    const form = wireReservationForm({ prefix: 'er', availableRigs, reservation: r, currentRigIds, pricingContext });
    const submit = $('#editReservationForm button[type="submit"]');

    // Membresía del cliente (nivel y horas gratis que le quedan sin contar
    // esta reserva): hasta tenerla no se puede guardar un precio nuevo.
    if (r.uid) {
        submit.disabled = true;
        loadMemberContext(r)
            .then((context) => {
                Object.defineProperties(pricingContext, Object.getOwnPropertyDescriptors(context));
            })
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

    /*
     * Reconcilia los reservationLocks viejos contra los nuevos dentro de
     * una transacción: solo se revisan los slots que la reserva NO tenía
     * ya; los que ya no hacen falta se liberan.
     */
    $('#editReservationForm').onsubmit = async (event) => {
        event.preventDefault();
        const { pricing, selectedRigs, kept } = form.calculate();
        if (!selectedRigs.length) return toast('Seleccioná al menos un simulador.', 'error');
        const customerUpdate = planCustomerUpdate(r, {
            name: $('#erName').value,
            phone: $('#erPhone').value,
            email: $('#erEmail').value
        });
        if (customerUpdate.error) return toast(customerUpdate.error, 'error');

        const ok = await withBusy(
            event.currentTarget.querySelector('button[type="submit"]'),
            'GUARDANDO...',
            () =>
                saveReservationEdit(firestore, {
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
                success: customerUpdate.remove.length
                    ? 'Cambios guardados. El bot vuelve a mandarle el WhatsApp al número nuevo.'
                    : 'Cambios guardados.',
                error: 'No se pudieron guardar los cambios.'
            }
        );
        if (ok) {
            const before = Number(r.pricing?.total ?? 0);
            logAction('edit', reservationTarget(r), kept ? 'Mismo precio' : `Total ${money(before)} → ${money(pricing.total)}`);
            closeModal();
            closeDrawer();
            if (typeof onSaved === 'function') await onSaved();
        } else if ($('#editReservationForm')) {
            form.markTaken();
        }
    };
}

/* =========================================================
   SOLICITUDES (cambiar fecha / hora o cancelar, desde el sitio)

   Nada cambia solo: un cambio de fecha abre EDITAR con lo que
   pidió el cliente (mismas revisiones de choque y precio) y la
   solicitud se aprueba al guardar; una cancelación usa la misma
   cancelación de ELIMINAR (libera los horarios). Rechazar pide
   un motivo opcional que el cliente ve en MIS RESERVAS.
   ========================================================= */

function requestReservation(request) {
    return reservations.find((r) => r.id === request.reservationId) || null;
}

async function fetchReservation(id) {
    const local = reservations.find((r) => r.id === id);
    if (local) return local;
    const snapshot = await getDoc(doc(db, 'reservations', id));
    return snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } : null;
}

function renderChangeRequests() {
    const n = changeRequests.length;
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

    body.innerHTML = changeRequests
        .map((request) => {
            const reservation = requestReservation(request);
            const created = typeof request.createdAt?.toDate === 'function' ? request.createdAt.toDate() : new Date(request.createdAt || 0);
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
    const batch = writeBatch(db);
    const note = String(adminNote || '').trim().slice(0, 300) || null;
    batch.update(doc(db, 'changeRequests', request.id), {
        status,
        resolvedAt: serverTimestamp(),
        resolvedBy: currentUser.uid,
        adminNote: note
    });
    const reservation = await fetchReservation(request.reservationId);
    if (reservation) {
        batch.update(doc(db, 'reservations', request.reservationId), {
            'changeRequest.status': status,
            'changeRequest.adminNote': note
        });
    }
    await batch.commit();
    const target = { type: 'reservation', id: request.reservationId, label: `${request.reservationCode || request.reservationId} · ${request.customer?.name || 'Cliente'}` };
    logAction(status === 'approved' ? 'changeApprove' : 'changeReject', target, `${requestTypeLabel(request)} · ${requestedLabel(request)}${note ? ` · ${note}` : ''}`);
}

function replyToast(request, outcome, note = '') {
    const wa = whatsappUrl(request.customer?.phoneNumber, replyMessage(request, outcome, note));
    if (!wa) return;
    document.querySelector('.request-reply')?.remove();
    const box = document.createElement('div');
    box.className = 'request-reply';
    box.setAttribute('role', 'status');
    box.innerHTML = `<span>¿Le avisás al cliente?</span><a href="${esc(wa)}" target="_blank" rel="noopener noreferrer">ESCRIBIRLE POR WHATSAPP</a><button type="button" aria-label="Cerrar">×</button>`;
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
        openEditReservation(reservation, {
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
        message: `${request.reservationCode || ''} · ${request.customer?.name || 'Cliente'} · ${currentLabel(request, reservation)}. Se cancela y se liberan sus horarios.${reservation.payment?.method === 'paypal' ? ' Pagó con PayPal: hacé el reembolso en REEMBOLSOS.' : ''}`,
        confirmLabel: 'CANCELAR RESERVA',
        danger: true
    });
    if (!answer) return;

    const rigIds = [...new Set([
        ...rigs.filter((rig) => hasRig(reservation, rig)).map((rig) => rig.id),
        ...rr(reservation).map((x) => (typeof x === 'string' ? x : x.id || x.rigId)).filter(Boolean)
    ])];

    const ok = await withBusy(
        button,
        'CANCELANDO...',
        async () => {
            await deleteReservation(firestore, { reservation, rigIds, uid: auth.currentUser.uid, mode: 'cancel' });
            await resolveChangeRequest(request, 'approved');
        },
        { success: `Reserva ${request.reservationCode || ''} cancelada.`, error: 'No se pudo cancelar la reserva.' }
    );
    if (ok) replyToast(request, 'approved');
}

async function rejectChangeRequest(request, button) {
    const reservation = requestReservation(request);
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
        success: 'Solicitud rechazada.',
        error: 'No se pudo rechazar la solicitud.'
    });
    if (ok && !closing) replyToast(request, 'rejected', answer.reason);
}

$('#requestsTable')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-request-action]');
    if (!button) return;
    const id = button.closest('tr')?.dataset.request;
    const request = changeRequests.find((x) => x.id === id);
    if (!request) return;
    const action = button.dataset.requestAction;
    if (action === 'approve') approveChangeRequest(request, button);
    if (action === 'reject') rejectChangeRequest(request, button);
    if (action === 'open') openReservation(request.reservationId);
});

$('#newReservationBtn').onclick = () =>
    openNewReservation({ date: calendarMode === 'day' ? $('#calendarDate').value || today() : today() });

/*
 * NUEVA RESERVA. Desde una celda vacía del calendario llega con la fecha,
 * la hora y el simulador ya elegidos.
 */
function openNewReservation({ date = today(), time = '', rigId = '' } = {}) {
    const availableRigs = activeRigs();

    modal(`
        <span class="eyebrow">RESERVA ADMINISTRATIVA</span>
        <h2>NUEVA RESERVA</h2>
        <form id="manualReservationForm">
            <label>NOMBRE<input id="mrName" type="text" required autocomplete="off"></label>
            <div class="form-row">
                <label>USUARIO / CORREO<input id="mrUser" type="text" placeholder="Opcional" autocomplete="off"></label>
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
            <button type="submit" class="primary">CREAR RESERVA</button>
        </form>
    `);

    const form = wireReservationForm({ prefix: 'mr', availableRigs });
    $('#mrName').focus();

    $('#manualReservationForm').onsubmit = async (event) => {
        event.preventDefault();
        const { pricing, selectedRigs } = form.calculate();
        const name = $('#mrName').value.trim();
        if (!name) return toast('Ingresá el nombre del cliente.', 'error');
        if (!selectedRigs.length) return toast('Seleccioná al menos un simulador.', 'error');

        /*
         * En una transacción: primero se revisa que ningún simulador elegido
         * tenga ya un lock activo para ese horario (igual que
         * api/reservations/create.js en el sitio público), y solo si todos
         * están libres se crea la reserva junto con sus reservationLocks.
         */
        const code = `ADM-${Date.now().toString().slice(-6)}`;
        const date = $('#mrDate').value;
        const ok = await withBusy(
            event.currentTarget.querySelector('button[type="submit"]'),
            'CREANDO...',
            () =>
                createManualReservation(firestore, {
                    date,
                    time: $('#mrTime').value,
                    duration: Number($('#mrDuration').value),
                    selectedRigs,
                    customer: { name, email: $('#mrUser').value.trim(), phone: $('#mrPhone').value.trim() },
                    paymentMethod: $('#mrPayment').value,
                    status: $('#mrStatus').value,
                    code,
                    uid: auth.currentUser.uid,
                    pricing
                }),
            { success: `Reserva ${code} creada.`, error: 'No se pudo crear la reserva.' }
        );
        if (ok) {
            logAction('create', { type: 'reservation', id: code, label: `${code} · ${name}` }, `${fdate(date)} · ${money(pricing.total)}`);
            closeModal();
            // Mostrar el día de la reserva recién creada.
            $('#calendarDate').value = date;
            renderCalendar();
        } else if ($('#manualReservationForm')) {
            form.markTaken();
        }
    };
}

/* =========================================================
   RIGS
   ========================================================= */

function status(s) {
    return { active: 'DISPONIBLE', maintenance: 'MANTENIMIENTO', disabled: 'DESACTIVADO' }[s] || 'DISPONIBLE';
}

function renderRigs() {
    const prices = readPrices(settings);
    const c = {
        total: rigs.length,
        active: rigs.filter((x) => (x.status || 'active') === 'active').length,
        maintenance: rigs.filter((x) => x.status === 'maintenance').length,
        disabled: rigs.filter((x) => x.status === 'disabled').length
    };
    $('#rigMetrics').innerHTML = [
        ['TOTAL', c.total],
        ['DISPONIBLES', c.active],
        ['MANTENIMIENTO', c.maintenance],
        ['DESACTIVADOS', c.disabled]
    ]
        .map((x) => `<div class="metric"><span>${x[0]}</span><strong>${x[1]}</strong></div>`)
        .join('');
    $('#rigList').innerHTML = rigs.length
        ? rigs
              .map((r) => {
                  const type = normalizeRigType(r.type);
                  return `<div class="rig"><div class="num">${esc(String(r.order ?? '--').padStart(2, '0'))}</div><div><strong>${esc(r.name)} <span class="status ${esc(r.status)}">${status(r.status)}</span></strong><small>${esc(type.toUpperCase())} · ${money(prices[type])}/H</small></div><button class="mini" data-edit="${esc(r.id)}">EDITAR</button></div>`;
              })
              .join('')
        : '<div class="empty-admin">NO HAY RIGS CREADOS</div>';
    $$('[data-edit]').forEach((b) => (b.onclick = () => rigModal(rigs.find((x) => x.id === b.dataset.edit))));
}

$('#newRigBtn').onclick = () => rigModal();

function rigModal(r) {
    const prices = readPrices(settings);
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
        const d = {
            name: $('#rn').value.trim(),
            order: +$('#ro').value,
            type: $('#rt').value,
            status: $('#rs').value,
            updatedAt: serverTimestamp()
        };
        const ok = await withBusy(
            e.currentTarget.querySelector('button[type="submit"]'),
            'GUARDANDO...',
            () => (r ? updateDoc(doc(db, 'rigs', r.id), d) : addDoc(collection(db, 'rigs'), { ...d, createdAt: serverTimestamp() })),
            { success: r ? 'Rig actualizado.' : 'Rig creado.', error: 'No se pudo guardar el rig.' }
        );
        if (ok) closeModal();
    };
    $('#delRig')?.addEventListener('click', async (e) => {
        const button = e.currentTarget;
        const answer = await confirmDialog({
            title: '¿ELIMINAR ESTE RIG?',
            message: `${r.name}. Las reservas que ya lo tienen no cambian. Si solo está fuera de servicio, mejor ponelo en MANTENIMIENTO o DESACTIVADO.`,
            confirmLabel: 'ELIMINAR',
            danger: true
        });
        if (!answer) return;
        const ok = await withBusy(button, 'ELIMINANDO...', () => deleteDoc(doc(db, 'rigs', r.id)), {
            success: 'Rig eliminado.',
            error: 'No se pudo eliminar el rig.'
        });
        if (ok) closeModal();
    });
}

/* =========================================================
   VENTAS

   Los filtros de esta vista se buscan por [data-range]: antes el
   selector era `.filter`, que también agarraba los botones CON SALDO /
   REEMBOLSADAS / TODAS de REEMBOLSOS y les pisaba el click.
   ========================================================= */

$$('[data-range]').forEach(
    (b) =>
        (b.onclick = () => {
            $$('[data-range]').forEach((x) => x.classList.toggle('active', x === b));
            range = b.dataset.range;
            $('#customRange').hidden = range !== 'custom';
            if (range === 'custom') {
                if (!$('#salesFrom').value) $('#salesFrom').value = `${today().slice(0, 8)}01`;
                if (!$('#salesTo').value) $('#salesTo').value = today();
                applyCustomRange();
            } else {
                maybeLoadArchive();
                renderSales();
            }
        })
);

$('#salesFrom').onchange = applyCustomRange;
$('#salesTo').onchange = applyCustomRange;

/*
 * Rango PERSONALIZADO. Si empieza antes de liveStart (lo que traen los
 * listeners), esos meses se leen aparte, una sola vez por cambio.
 */
let archiveRequest = 0;

async function applyCustomRange() {
    customRange = { from: $('#salesFrom').value, to: $('#salesTo').value };
    if (customRange.from && customRange.to && customRange.to < customRange.from) {
        toast('La fecha final es anterior a la inicial.', 'error');
        return;
    }
    // Lo anterior a liveStart no llega por los listeners: se lee aparte.
    const boundary = liveStart || yearStartDate();
    const request = ++archiveRequest;
    archive = { reservations: [], sales: [] };
    if (customRange.from && customRange.from < boundary) {
        $('#salesTable').innerHTML = '<tr><td colspan="5">Cargando ventas anteriores...</td></tr>';
        try {
            const until = customRange.to && customRange.to < boundary ? customRange.to : addDays(boundary, -1);
            const [y, m, d] = until.split('-').map(Number);
            const [rs, ss] = await Promise.all([
                getDocs(query(collection(db, 'reservations'), where('date', '>=', customRange.from), where('date', '<=', until))),
                getDocs(
                    query(
                        collection(db, 'sales'),
                        where('createdAt', '>=', Timestamp.fromDate(new Date(`${customRange.from}T00:00`))),
                        where('createdAt', '<', Timestamp.fromDate(new Date(y, m - 1, d + 1)))
                    )
                )
            ]);
            if (request !== archiveRequest) return;
            archive = {
                reservations: rs.docs.map((x) => ({ id: x.id, ...x.data() })),
                sales: ss.docs.map((x) => ({ id: x.id, ...x.data() }))
            };
        } catch (error) {
            toastError(error, 'No se pudieron cargar las ventas anteriores.');
        }
    }
    if (request === archiveRequest) renderSales();
}

function salesRows() {
    const byId = (list) => [...new Map(list.map((x) => [x.id, x])).values()];
    const allReservations = range === 'custom' ? byId([...archive.reservations, ...reservations]) : reservations;
    const allSales = range === 'custom' ? byId([...archive.sales, ...sales]) : sales;
    const a = allReservations
        .filter((r) => r.status === 'approved')
        .map((r) => ({
            id: r.id,
            type: 'reservation',
            description: `Reserva ${r.code || r.id}${r.customer?.name ? ` · ${r.customer.name}` : ''}`,
            total: +(r.pricing?.total || 0),
            paymentMethod: typeof r.payment === 'string' ? r.payment : r.payment?.method,
            date: dt(r.confirmation?.approvedAt) || dt(r.updatedAt) || dt(r.createdAt)
        }));
    const b = allSales.map((s) => ({ ...s, type: s.type || 'manual', date: dt(s.createdAt), total: +s.total || 0 }));
    return [...a, ...b]
        .filter((x) => isInSalesRange(x.date, range, new Date(), customRange))
        .sort((x, y) => y.date - x.date);
}

function renderSales() {
    const rows = salesRows();
    lastSalesRows = rows;
    const total = rows.reduce((sum, x) => sum + x.total, 0);
    $('#salesMetrics').innerHTML = [
        ['VENTAS TOTALES', money(total)],
        ['TRANSACCIONES', rows.length],
        ['PROMEDIO', money(rows.length ? total / rows.length : 0)],
        ['RESERVAS', rows.filter((x) => x.type === 'reservation').length]
    ]
        .map((x) => `<div class="metric"><span>${x[0]}</span><strong>${x[1]}</strong></div>`)
        .join('');

    $('#paymentBreakdown').innerHTML = paymentBreakdown(rows)
        .map(
            (p) => `<div class="breakdown-item">
                <span>${esc(p.label)}</span>
                <strong>${money(p.total)}</strong>
                <small>${plural(p.count, 'TRANSACCIÓN', 'TRANSACCIONES')} · ${total ? Math.round((p.total / total) * 100) : 0}%</small>
                <div class="bar"><i style="width:${total ? Math.round((p.total / total) * 100) : 0}%"></i></div>
            </div>`
        )
        .join('');

    $('#salesTable').innerHTML = rows.length
        ? rows
              .map(
                  (s) =>
                      `<tr><td>${s.date ? s.date.toLocaleDateString('es-HN') : 'N/D'}</td><td>${esc(saleDescription(s))}</td><td>${esc(paymentLabel(s.paymentMethod))}</td><td>${s.type === 'reservation' ? 'RESERVA' : 'MANUAL'}</td><td>${money(s.total)}</td></tr>`
              )
              .join('')
        : '<tr><td colspan="5">No hay ventas en este período.</td></tr>';
    $('#exportSalesBtn').disabled = !rows.length;
}

$('#exportSalesBtn').onclick = () => {
    if (!lastSalesRows.length) return;
    const label = range === 'custom' ? `${customRange.from || 'inicio'}_a_${customRange.to || 'hoy'}` : `${range}_${today()}`;
    downloadCsv(salesCsv(lastSalesRows), `ventas_inercia_${label}.csv`);
    toast(`${plural(lastSalesRows.length, 'venta exportada', 'ventas exportadas')}.`);
};

/*
 * OCUPACIÓN (VENTAS): simuladores ocupados en promedio por día y hora en
 * las últimas 4, 8 o 12 semanas (sin hoy). Se lee una vez por sesión
 * (12 semanas de reservas) y los botones solo cambian el rango.
 */
let heatLoading = false;
const HEAT_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

async function loadHeatmap() {
    if (heatLoading) return;
    heatLoading = true;
    $('#heatmap').innerHTML = '<p class="settings-description">Cargando…</p>';
    try {
        const to = today();
        const snap = await getDocs(
            query(collection(db, 'reservations'), where('date', '>=', addDays(to, -84)), where('date', '<', to))
        );
        heatReservations = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderHeatmap();
    } catch (error) {
        console.error('[OCUPACIÓN]', error);
        heatReservations = null;
        $('#heatmap').innerHTML = '<p class="settings-description">No se pudo cargar la ocupación.</p>';
    } finally {
        heatLoading = false;
    }
}

function renderHeatmap() {
    if (!heatReservations) return;
    const to = today();
    const { cells, hours } = occupancyHeatmap(heatReservations, { from: addDays(to, -7 * heatWeeks), to });
    const box = $('#heatmap');
    if (!hours.length) {
        box.innerHTML = '<p class="settings-description">No hay reservas aprobadas en estas semanas.</p>';
        return;
    }
    const rigTotal = Math.max(1, activeRigs().length);
    const rowsHours = [];
    for (let h = hours[0]; h <= hours[hours.length - 1]; h += 1) rowsHours.push(h);
    const label = (h) => ftime(`${String(h).padStart(2, '0')}:00`);

    box.innerHTML = `<table class="heat-table">
        <thead><tr><th></th>${HEAT_WEEKDAYS.map((d) => `<th>${DAY_SHORT[d]}</th>`).join('')}</tr></thead>
        <tbody>${rowsHours
            .map(
                (h) =>
                    `<tr><th>${esc(label(h))}</th>${HEAT_WEEKDAYS.map((d) => {
                        const value = cells[d]?.[h] || 0;
                        const level = Math.min(1, value / rigTotal);
                        return `<td style="--heat:${level.toFixed(2)}" title="${DAY_SHORT[d]} ${esc(label(h))}: ${value} de ${rigTotal} simuladores en promedio">${value ? value.toLocaleString('es-HN') : ''}</td>`;
                    }).join('')}</tr>`
            )
            .join('')}</tbody>
    </table>`;
}

$$('[data-heat-weeks]').forEach(
    (b) =>
        (b.onclick = () => {
            heatWeeks = Number(b.dataset.heatWeeks);
            $$('[data-heat-weeks]').forEach((x) => x.classList.toggle('active', x === b));
            renderHeatmap();
        })
);

$('#newSaleBtn').onclick = () => {
    const activeProducts = products.filter((product) => product.active !== false);

    modal(`
        <span class="eyebrow">VENTA ADMINISTRATIVA</span>
        <h2>NUEVA VENTA</h2>
        <form id="saleForm">
            <label>PRODUCTO
                <select id="saleProduct">
                    <option value="">OTRO / MANUAL</option>
                    ${activeProducts.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} — ${money(p.price)}</option>`).join('')}
                </select>
            </label>
            <label>PRODUCTO / CONCEPTO<input id="sd" required autocomplete="off"></label>
            <div class="form-row">
                <label>CANTIDAD<input id="sq" type="number" min="1" step="1" value="1" required></label>
                <label>PRECIO UNITARIO<input id="sp" type="number" min="0" step="0.01" required></label>
            </div>
            <label>MÉTODO
                <select id="sm">
                    <option value="efectivo">EFECTIVO</option>
                    <option value="transferencia">TRANSFERENCIA</option>
                    <option value="tarjeta">TARJETA</option>
                </select>
            </label>
            <div class="manual-total"><span>TOTAL</span><strong id="saleTotal">L 0</strong></div>
            <button class="primary" type="submit">REGISTRAR VENTA</button>
        </form>
    `);

    const calculate = () => {
        $('#saleTotal').textContent = money((Number($('#sq').value) || 0) * (Number($('#sp').value) || 0));
    };

    $('#saleProduct').onchange = (e) => {
        const product = products.find((p) => p.id === e.target.value);
        $('#sd').value = product ? product.name : '';
        $('#sp').value = product ? Number(product.price || 0) : '';
        calculate();
    };
    $('#sq').oninput = calculate;
    $('#sp').oninput = calculate;
    $('#saleProduct').focus();

    $('#saleForm').onsubmit = async (e) => {
        e.preventDefault();
        const quantity = Number($('#sq').value);
        const unitPrice = Number($('#sp').value);
        if (!(quantity > 0) || !(unitPrice >= 0)) return toast('Revisá la cantidad y el precio.', 'error');
        const total = Math.round(quantity * unitPrice * 100) / 100;
        const ok = await withBusy(
            e.currentTarget.querySelector('button[type="submit"]'),
            'REGISTRANDO...',
            () =>
                addDoc(collection(db, 'sales'), {
                    type: 'manual',
                    productId: $('#saleProduct').value || null,
                    description: $('#sd').value.trim(),
                    quantity,
                    unitPrice,
                    total,
                    paymentMethod: $('#sm').value,
                    createdBy: auth.currentUser.uid,
                    createdAt: serverTimestamp()
                }),
            { success: `Venta registrada: ${money(total)}.`, error: 'No se pudo registrar la venta.' }
        );
        if (ok) closeModal();
    };
};

/* =========================================================
   MODAL
   ========================================================= */

function modal(h) {
    productsModalOpen = false;
    $('#modalContent').innerHTML = h;
    $('#modalBackdrop').hidden = false;
}

function closeModal() {
    productsModalOpen = false;
    $('#modalBackdrop').hidden = true;
    $('#modalContent').innerHTML = '';
}

$('#modalClose').onclick = closeModal;

$('#modalBackdrop').onclick = (e) => {
    if (e.target === $('#modalBackdrop')) closeModal();
};

/* =========================================================
   CONFIGURACIÓN

   Guarda en las claves que lee el sitio público (prices, hours). Ver
   js/settings-logic.js.
   ========================================================= */

function renderHoursForm() {
    const hours = readHours(settings);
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

function renderSettingsForms() {
    const prices = readPrices(settings);
    $('#standardPrice').value = prices.standard;
    $('#premiumPrice').value = prices.premium;
    renderHoursForm();
}

async function loadSettings() {
    try {
        const s = await getDoc(doc(db, 'settings', 'reservations'));
        settings = s.exists() ? s.data() : {};
    } catch (error) {
        toastError(error, 'No se pudo cargar la configuración.');
    }
    renderSettingsForms();
    renderRigs();
    renderCalendar();
    renderPromos();
    loadBotConfig();
}

/* ---------- BOT DE WHATSAPP (settings/botConfig) ---------- */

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
        const snapshot = await getDoc(doc(db, 'settings', 'botConfig'));
        raw = snapshot.exists() ? snapshot.data() : {};
    } catch (error) {
        console.error('[BOT]', error);
        if (error?.code === 'permission-denied') {
            toast('Las reglas de Firestore no dejan leer los ajustes del bot (settings/botConfig).', 'error');
        }
    }
    renderBotConfigForm(readBotConfig(raw));
}

document.querySelector('#botConfigForm').onsubmit = async (e) => {
    e.preventDefault();
    const form = {};
    document.querySelectorAll('#botConfigForm [data-bot]').forEach((input) => {
        const [section, key] = input.dataset.bot.split('.');
        form[section] = form[section] || {};
        form[section][key] = input.type === 'checkbox' ? input.checked : input.value;
    });
    const { payload, error } = buildBotConfigPayload(form);
    if (error) return toast(error, 'error');
    await withBusy(
        e.currentTarget.querySelector('button[type="submit"]'),
        'GUARDANDO...',
        () => setDoc(doc(db, 'settings', 'botConfig'), { ...payload, updatedAt: serverTimestamp() }, { merge: true }),
        { success: 'Ajustes del bot guardados. Ya aplican.', error: 'No se pudieron guardar los ajustes del bot.' }
    );
};

$('#pricingForm').onsubmit = async (e) => {
    e.preventDefault();
    const payload = buildPricesPayload({ standard: $('#standardPrice').value, premium: $('#premiumPrice').value });
    if (payload.error) return toast(payload.error, 'error');
    const ok = await withBusy(
        e.currentTarget.querySelector('button[type="submit"]'),
        'GUARDANDO...',
        () => setDoc(doc(db, 'settings', 'reservations'), { ...payload, updatedAt: serverTimestamp() }, { merge: true }),
        { success: 'Precios guardados. Ya aplican en el sitio.', error: 'No se pudieron guardar los precios.' }
    );
    if (ok) {
        settings = { ...settings, ...payload };
        logAction('settings', { type: 'settings', id: 'prices', label: 'Precios' }, `Standard ${money(payload.prices.standard)} · Premium ${money(payload.prices.premium)}`);
        renderRigs();
        renderCalendar();
        renderPromos();
    }
};

$('#scheduleForm').onsubmit = async (e) => {
    e.preventDefault();
    const rows = $$('#hoursTable .hours-row').map((row) => ({
        day: Number(row.dataset.day),
        closed: row.querySelector('[data-closed]').checked,
        open: row.querySelector('[data-open]').value,
        close: row.querySelector('[data-close]').value
    }));
    const payload = buildHoursPayload(rows);
    if (payload.error) return toast(payload.error, 'error');
    const ok = await withBusy(
        e.currentTarget.querySelector('button[type="submit"]'),
        'GUARDANDO...',
        () => setDoc(doc(db, 'settings', 'reservations'), { ...payload, updatedAt: serverTimestamp() }, { merge: true }),
        { success: 'Horario guardado. Ya aplica en el sitio.', error: 'No se pudo guardar el horario.' }
    );
    if (ok) {
        settings = { ...settings, hours: { ...(settings.hours || {}), ...payload.hours } };
        logAction('settings', { type: 'settings', id: 'hours', label: 'Horario de atención' });
        renderCalendar();
    }
};

/* =========================================================
   PRODUCTOS
   ========================================================= */

$('#manageProductsBtn').onclick = () => renderProductsModal();

function renderProductsModal() {
    const scroll = $('.product-admin-list')?.scrollTop || 0;
    modal(`
        <span class="eyebrow">CATÁLOGO INTERNO</span>
        <h2>PRODUCTOS</h2>
        <form id="productForm">
            <div class="form-row">
                <label>NOMBRE<input id="productName" required autocomplete="off"></label>
                <label>PRECIO<input id="productPrice" type="number" min="0" step="0.01" required></label>
            </div>
            <button class="primary" type="submit">AGREGAR PRODUCTO</button>
        </form>
        <div class="product-admin-list">
            ${
                products.length
                    ? products
                          .map(
                              (p) => `<form class="product-admin-item${p.active === false ? ' inactive' : ''}" data-product="${esc(p.id)}">
                                <input name="name" value="${esc(p.name)}" required aria-label="Nombre">
                                <input name="price" type="number" min="0" step="0.01" value="${esc(p.price)}" required aria-label="Precio">
                                <div class="product-actions">
                                    <button type="submit" class="mini">GUARDAR</button>
                                    <button type="button" class="mini" data-toggle>${p.active === false ? 'ACTIVAR' : 'DESACTIVAR'}</button>
                                    <button type="button" class="danger mini" data-delete>ELIMINAR</button>
                                </div>
                            </form>`
                          )
                          .join('')
                    : '<div class="empty-admin">NO HAY PRODUCTOS CREADOS</div>'
            }
        </div>
        <p class="settings-description">Los productos desactivados no aparecen en NUEVA VENTA, pero las ventas ya registradas no cambian.</p>
    `);
    productsModalOpen = true;
    const list = $('.product-admin-list');
    if (list) list.scrollTop = scroll;

    $('#productForm').onsubmit = async (e) => {
        e.preventDefault();
        const name = $('#productName').value.trim();
        const price = Number($('#productPrice').value);
        if (!name || !(price >= 0)) return toast('Revisá el nombre y el precio.', 'error');
        await withBusy(
            e.currentTarget.querySelector('button[type="submit"]'),
            'AGREGANDO...',
            () =>
                addDoc(collection(db, 'products'), {
                    name,
                    price,
                    active: true,
                    createdBy: auth.currentUser.uid,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                }),
            { success: `${name} agregado.`, error: 'No se pudo agregar el producto.' }
        );
    };

    $$('.product-admin-item').forEach((item) => {
        const id = item.dataset.product;
        const product = products.find((p) => p.id === id);
        item.onsubmit = async (e) => {
            e.preventDefault();
            const name = item.elements.name.value.trim();
            const price = Number(item.elements.price.value);
            if (!name || !(price >= 0)) return toast('Revisá el nombre y el precio.', 'error');
            await withBusy(
                item.querySelector('button[type="submit"]'),
                '...',
                () => updateDoc(doc(db, 'products', id), { name, price, updatedAt: serverTimestamp() }),
                { success: 'Producto actualizado.', error: 'No se pudo actualizar el producto.' }
            );
        };
        item.querySelector('[data-toggle]').onclick = (e) =>
            withBusy(
                e.currentTarget,
                '...',
                () => updateDoc(doc(db, 'products', id), { active: product?.active === false, updatedAt: serverTimestamp() }),
                {
                    success: product?.active === false ? 'Producto activado.' : 'Producto desactivado.',
                    error: 'No se pudo cambiar el producto.'
                }
            );
        item.querySelector('[data-delete]').onclick = async (e) => {
            const button = e.currentTarget;
            const answer = await confirmDialog({
                title: '¿ELIMINAR PRODUCTO?',
                message: `${product?.name || ''}. Si solo no lo vendés por ahora, mejor desactivalo.`,
                confirmLabel: 'ELIMINAR',
                danger: true
            });
            if (!answer) return;
            await withBusy(button, '...', () => deleteDoc(doc(db, 'products', id)), {
                success: 'Producto eliminado.',
                error: 'No se pudo eliminar el producto.'
            });
        };
    });
}

/* =========================================================
   BLOQUEOS DE HORARIO
   ========================================================= */

const lockdownForm = $('#lockdownForm');
const lockdownList = $('#lockdownList');
$('#lockdownDate').value = today();

function lockdownItem(lock) {
    return `<div class="lockdown-item">
        <div class="lockdown-date">
            <strong>${esc(dayName(lock.date))} ${esc(fdate(lock.date))}</strong>
            <span>${esc(ftime(lock.start))} — ${esc(ftime(lock.end))}</span>
        </div>
        <div class="lockdown-info">${lock.reason ? `<small>${esc(lock.reason)}</small>` : ''}</div>
        <button type="button" class="danger lockdown-delete" data-id="${esc(lock.id)}">ELIMINAR</button>
    </div>`;
}

// Los próximos primero; los que ya pasaron quedan plegados abajo.
function renderLockdowns() {
    const upcoming = lockdowns.filter((l) => String(l.date || '') >= today());
    const past = lockdowns.filter((l) => String(l.date || '') < today()).reverse();

    lockdownList.innerHTML = `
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
            const answer = await confirmDialog({ title: '¿ELIMINAR ESTE BLOQUEO?', confirmLabel: 'ELIMINAR', danger: true });
            if (!answer) return;
            await withBusy(button, '...', () => deleteDoc(doc(db, 'availabilityLockdowns', button.dataset.id)), {
                success: 'Bloqueo eliminado.',
                error: 'No se pudo eliminar el bloqueo.'
            });
        };
    });
}

lockdownForm.onsubmit = async (event) => {
    event.preventDefault();
    const submit = event.currentTarget.querySelector('button[type="submit"]');
    const date = $('#lockdownDate').value;
    const start = $('#lockdownStart').value;
    const end = $('#lockdownEnd').value;
    const reason = $('#lockdownReason').value.trim();

    if (!date || !start || !end) return toast('Completá la fecha y las horas.', 'error');
    if (end <= start) return toast('La hora final debe ser posterior a la hora inicial.', 'error');

    // Un bloqueo no cancela las reservas que ya hay: avisar antes.
    const affected = reservations.filter((r) => {
        if (r.date !== date || !isCalendarReservation(r)) return false;
        const [a, b] = reservationWindow(r);
        return a < hm(end) && hm(start) < b;
    });
    if (affected.length) {
        const answer = await confirmDialog({
            title: 'YA HAY RESERVAS EN ESE HORARIO',
            message: `${plural(affected.length, 'reserva', 'reservas')} (${affected
                .map((r) => r.customer?.name || r.code)
                .join(', ')}) ${affected.length === 1 ? 'no se cancela sola' : 'no se cancelan solas'}. ¿Bloquear igual?`,
            confirmLabel: 'BLOQUEAR IGUAL'
        });
        if (!answer) return;
    }

    const ok = await withBusy(
        submit,
        'BLOQUEANDO...',
        () =>
            addDoc(collection(db, 'availabilityLockdowns'), {
                date,
                start,
                end,
                reason: reason || null,
                active: true,
                createdBy: auth.currentUser?.uid || null,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            }),
        { success: 'Horario bloqueado.', error: 'No se pudo crear el bloqueo.' }
    );
    if (ok) {
        lockdownForm.reset();
        $('#lockdownDate').value = today();
    }
};

/* =========================================================
   USUARIOS

   Todos los usuarios registrados (users/{uid}) con su reputación. La
   lógica y las lecturas viven en js/user-reputation.js. Se cargan una
   sola vez al abrir la vista (no hay listener), porque cada lectura
   cuenta contra la cuota de Firestore; ACTUALIZAR vuelve a leer. Tocar
   una fila abre el historial de reservas de ese usuario.
   ========================================================= */

const userDeps = { db, collection, query, where, getDocs, doc, updateDoc, serverTimestamp };

/*
 * memberships/{uid} de todos (una lectura por membresía). Si las reglas
 * todavía no dejan leerlas, la columna queda en N/D y el resto funciona.
 */
async function loadMemberships() {
    try {
        const snap = await getDocs(collection(db, 'memberships'));
        return new Map(snap.docs.map((d) => [d.id, d.data()]));
    } catch (error) {
        console.warn('[USUARIOS] Membresías:', error?.code || error);
        return null;
    }
}

const userMembership = (u) => membershipState(membershipDocs?.get(u.id) || null);
const fdateMs = (ms) => (ms ? new Date(ms).toLocaleDateString('es-HN') : 'N/D');

function membershipCell(u) {
    if (!membershipDocs) return '<span class="muted">N/D</span>';
    const m = userMembership(u);
    if (m.active) {
        const tierClass = m.tier ? `member-${m.tier.toLowerCase()}` : 'member-paypal';
        const until = m.until ? `<small>${m.renews ? 'renueva' : 'hasta'} ${esc(fdateMs(m.until))}</small>` : '';
        return `<span class="member-badge ${tierClass}">${esc(m.label)}</span>${until}`;
    }
    return m.label ? `<span class="muted">${esc(m.label)}</span>` : '<span class="muted">—</span>';
}

function renderExpiringMembers() {
    const box = $('#expiringMembers');
    const soon = membershipDocs ? expiringSoon(userRows.map((u) => ({ ...u, membership: userMembership(u) }))) : [];
    box.hidden = !soon.length;
    if (!soon.length) return;
    box.innerHTML = `
        <span class="eyebrow">MEMBRESÍAS</span>
        <h3>VENCEN ESTA SEMANA</h3>
        <div class="expiring-list">${soon
            .map(
                (u) =>
                    `<button type="button" class="history-item" data-expiring="${esc(u.id)}"><span><strong>${esc(u.name || u.email || 'Sin nombre')}</strong><small>${esc(u.membership.label)} · vence ${esc(fdateMs(u.membership.until))}</small></span></button>`
            )
            .join('')}</div>`;
    $$('[data-expiring]').forEach((b) => (b.onclick = () => openUserHistory(userRows.find((u) => u.id === b.dataset.expiring))));
}

async function loadUsers() {
    if (usersLoading) return;
    usersLoading = true;
    $('#usersTable').innerHTML = '<tr><td colspan="8">Cargando usuarios...</td></tr>';
    try {
        [userRows, membershipDocs] = await Promise.all([loadUserReputation(userDeps), loadMemberships()]);
    } catch (error) {
        console.error('[USUARIOS]', error);
        userRows = null;
        $('#usersTable').innerHTML = '<tr><td colspan="8">No se pudieron cargar los usuarios.</td></tr>';
        $('#userCount').textContent = '';
        return;
    } finally {
        usersLoading = false;
    }
    renderUsers();
}

function renderUsers() {
    if (!userRows) return;
    const membersOnly = $('#membersOnly').checked;
    const rows = filterUserRows(userRows, $('#userSearch').value).filter((u) => !membersOnly || userMembership(u).active);
    $('#userCount').textContent =
        rows.length === userRows.length ? `${userRows.length} USUARIOS` : `${rows.length} DE ${userRows.length} USUARIOS`;
    $('#usersTable').innerHTML = rows.length
        ? rows
              .map(
                  (u) =>
                      `<tr class="clickable" data-user="${esc(u.id)}" tabindex="0"><td>${esc(u.name || 'N/D')}</td><td>${esc(u.email || 'N/D')}</td><td>${esc(u.phone || 'N/D')}</td><td>${esc(u.createdAt ? dt(u.createdAt).toLocaleDateString('es-HN') : 'N/D')}</td><td>${u.rejected}</td><td>${u.noShows}</td><td><strong class="rep rep-${u.reputation}">${u.reputation}/${MAX_REPUTATION}</strong></td><td class="member-cell">${membershipCell(u)}</td></tr>`
              )
              .join('')
        : '<tr><td colspan="8">No hay usuarios que coincidan.</td></tr>';
    renderExpiringMembers();
    $$('[data-user]').forEach((tr) => {
        const open = () => openUserHistory(userRows.find((u) => u.id === tr.dataset.user));
        tr.onclick = open;
        tr.onkeydown = (e) => {
            if (e.key === 'Enter') open();
        };
    });
}

$('#refreshUsersBtn').onclick = loadUsers;
$('#userSearch').oninput = renderUsers;
$('#membersOnly').onchange = renderUsers;

/*
 * Historial de un usuario: sus reservas de todos los años, por uid (las
 * del sitio) y por correo (las manuales del panel se guardan sin uid).
 */
async function openUserHistory(user) {
    if (!user) return;
    drawerReservationId = null;
    $('#reservationDetail').innerHTML = `
        <span class="eyebrow">USUARIO</span>
        <h2>${esc(user.name || user.email || 'Sin nombre')}</h2>
        <div class="detail-grid">
            ${[
                ['CORREO', user.email],
                ['TELÉFONO', user.phone],
                ['REGISTRO', user.createdAt ? dt(user.createdAt).toLocaleDateString('es-HN') : ''],
                ['REPUTACIÓN', `${user.reputation}/${MAX_REPUTATION}`]
            ]
                .map((x) => `<div class="detail"><span>${x[0]}</span><strong>${esc(x[1] || 'N/D')}</strong></div>`)
                .join('')}
        </div>
        ${contactLinksHtml({ phone: user.phone, email: user.email })}
        <h3 class="history-title">MEMBRESÍA</h3>
        <div id="userMembership" class="member-box">Cargando...</div>
        <div id="userStats" class="detail-grid"></div>
        <h3 class="history-title">RESERVAS</h3>
        <div id="userHistory" class="user-history">Cargando...</div>
    `;
    openDrawer();
    loadUserMembership(user);

    try {
        const reservationsRef = collection(db, 'reservations');
        const queries = [getDocs(query(reservationsRef, where('uid', '==', user.id)))];
        if (user.email) queries.push(getDocs(query(reservationsRef, where('customer.email', '==', user.email))));
        const snaps = await Promise.all(queries);
        const list = [...new Map(snaps.flatMap((s) => s.docs).map((d) => [d.id, { id: d.id, ...d.data() }])).values()].sort(
            (a, b) => String(b.date).localeCompare(String(a.date)) || String(b.time).localeCompare(String(a.time))
        );
        const box = $('#userHistory');
        if (!box) return;
        const approved = list.filter((r) => r.status === 'approved');
        const spent = approved.reduce((s, r) => s + Number(r.pricing?.total || 0), 0);
        const played = approved.filter((r) => String(r.date) <= today() && r.noShow !== true);
        const hours = played.reduce((s, r) => s + (Number(r.duration) || 1) * ((r.rigs || r.simulators || []).length || 1), 0);
        $('#userStats').innerHTML = [
            ['TOTAL GASTADO', money(spent)],
            ['HORAS JUGADAS', `${hours} H`],
            ['ÚLTIMA VISITA', played.length ? fdate(played[0].date) : 'N/D']
        ]
            .map((x) => `<div class="detail"><span>${x[0]}</span><strong>${esc(x[1])}</strong></div>`)
            .join('');
        box.innerHTML = list.length
            ? `<p class="history-summary">${plural(list.length, 'RESERVA', 'RESERVAS')} · ${money(spent)} EN APROBADAS</p>${list
                  .map(
                      (r) => `<button type="button" class="history-item" data-history="${esc(r.id)}" ${
                          reservations.some((x) => x.id === r.id) || String(r.date) >= yearStartDate()
                              ? ''
                              : 'disabled title="De un año anterior"'
                      }>
                        <i class="dot ${esc(calendarStatus(r))}"></i>
                        <span><strong>${esc(fdate(r.date))} · ${esc(ftime(r.time))} · ${esc(r.duration || 1)} H</strong><small>${esc(r.code || r.id)} · ${esc(statusLabel(r))} · ${money(r.pricing?.total ?? r.total)}${
                            r.confirmation?.rejectionReason ? ` · ${esc(r.confirmation.rejectionReason)}` : ''
                        }</small></span>
                    </button>`
                  )
                  .join('')}`
            : '<p class="history-summary">Sin reservas.</p>';
        $$('[data-history]').forEach(
            (b) =>
                (b.onclick = async () => {
                    // Las de meses anteriores a liveStart están en el archivo del año.
                    if (!reservations.some((x) => x.id === b.dataset.history)) await ensureYearArchive();
                    openReservation(b.dataset.history);
                })
        );
    } catch (error) {
        console.error('[USUARIOS]', error);
        const box = $('#userHistory');
        if (box) box.textContent = 'No se pudo cargar el historial.';
    }
}

/*
 * MEMBRESÍA en el perfil del usuario: se lee el documento fresco (no el de
 * la lista) y se ofrece DAR, EXTENDER o QUITAR. Una de PayPal vigente solo
 * se muestra: la maneja PayPal.
 */
async function loadUserMembership(user) {
    let existing = null;
    try {
        const snap = await getDoc(doc(db, 'memberships', user.id));
        existing = snap.exists() ? snap.data() : null;
        membershipDocs?.set(user.id, existing);
    } catch (error) {
        console.error('[USUARIOS] Membresía:', error);
        const box = $('#userMembership');
        if (box) {
            box.textContent =
                error?.code === 'permission-denied'
                    ? 'Falta publicar las reglas de Firestore para ver y dar membresías.'
                    : 'No se pudo leer la membresía.';
        }
        return;
    }
    renderUserMembership(user, existing);
}

function renderUserMembership(user, existing) {
    const box = $('#userMembership');
    if (!box) return;
    const m = membershipState(existing);
    let text;
    if (m.active && m.source === 'manual') {
        text = `<strong>${esc(m.label)}</strong> · dada en el panel, vence ${esc(fdateMs(m.until))}${
            existing.note ? `<small>${esc(existing.note)}</small>` : ''
        }`;
    } else if (m.active) {
        text = `<strong>PAYPAL</strong> · ${m.renews ? `se renueva ${esc(fdateMs(m.until))}` : `cancelada, vale hasta ${esc(fdateMs(m.until))}`}<small>${esc(m.reason)}</small>`;
    } else {
        text = `<strong>SIN MEMBRESÍA</strong>${m.label ? ` · la anterior está ${esc(m.label.toLowerCase())}` : ''}`;
    }
    const buttons = !m.canGrant
        ? ''
        : m.active
          ? '<button id="grantMemberBtn" class="ghost" type="button">EXTENDER</button><button id="revokeMemberBtn" class="danger" type="button">QUITAR</button>'
          : '<button id="grantMemberBtn" class="primary" type="button">DAR MEMBRESÍA</button>';
    box.innerHTML = `<p>${text}</p>${buttons ? `<div class="actions">${buttons}</div>` : ''}`;
    $('#grantMemberBtn')?.addEventListener('click', () => openGrantMembership(user, existing));
    $('#revokeMemberBtn')?.addEventListener('click', (e) => revokeMembership(user, e.currentTarget));
}

const userTarget = (user) => ({ type: 'user', id: user.id, label: user.name || user.email || user.id });

function openGrantMembership(user, existing) {
    const state = membershipState(existing);
    const extending = state.active && state.source === 'manual';
    modal(`
        <span class="eyebrow">MEMBRESÍA</span>
        <h2>${extending ? 'EXTENDER' : 'DAR'} MEMBRESÍA</h2>
        <p class="settings-description">${esc(user.name || user.email || 'Usuario')}${
            extending ? ` · ${esc(state.label)} hasta ${esc(fdateMs(state.until))}. El tiempo se suma desde ese día.` : ''
        }</p>
        <form id="grantForm">
            <label>NIVEL<select id="gTier">${MANUAL_TIERS.map(
                (t) => `<option value="${t}" ${t === (state.tier || 'Gold') ? 'selected' : ''}>${t.toUpperCase()}</option>`
            ).join('')}</select></label>
            <div class="form-row">
                <label>DURACIÓN<input id="gAmount" type="number" min="1" max="1000" step="1" value="1" required></label>
                <label>UNIDAD<select id="gUnit">${Object.entries(PERIOD_UNITS)
                    .map(([key, unit]) => `<option value="${key}" ${key === 'meses' ? 'selected' : ''}>${unit.label}</option>`)
                    .join('')}</select></label>
            </div>
            <label>NOTA<input id="gNote" type="text" maxlength="200" placeholder="Opcional: premio, cortesía, canje…" autocomplete="off"></label>
            <p id="gPreview" class="price-note"></p>
            <button class="primary" type="submit">${extending ? 'EXTENDER' : 'DAR MEMBRESÍA'}</button>
        </form>
    `);

    const values = () => ({
        uid: user.id,
        tier: $('#gTier').value,
        amount: $('#gAmount').value,
        unit: $('#gUnit').value,
        note: $('#gNote').value,
        adminUid: currentUser.uid
    });
    const preview = () => {
        const result = buildGrant({ ...values(), existing });
        $('#gPreview').textContent = result.error
            ? result.error
            : `${result.doc.tier.toUpperCase()} hasta el ${fdateMs(result.until)}: ${periodLabel(Number($('#gAmount').value), $('#gUnit').value)}${result.extended ? ' más' : ''}.`;
        $('#gPreview').classList.toggle('is-error', Boolean(result.error));
    };
    ['#gTier', '#gAmount', '#gUnit'].forEach((id) => $(id).addEventListener('input', preview));
    preview();

    $('#grantForm').onsubmit = async (ev) => {
        ev.preventDefault();
        const ref = doc(db, 'memberships', user.id);
        let result = null;
        const ok = await withBusy(
            $('#grantForm button[type="submit"]'),
            'GUARDANDO...',
            async () => {
                // Se vuelve a leer: pudo suscribirse por PayPal mientras tanto.
                const snap = await getDoc(ref);
                const fresh = snap.exists() ? snap.data() : null;
                result = buildGrant({ ...values(), existing: fresh });
                if (result.error) throw new Error(result.error);
                const keepGrantedAt = result.extended && fresh?.grantedAt;
                await setDoc(ref, {
                    ...result.doc,
                    grantedAt: keepGrantedAt ? fresh.grantedAt : serverTimestamp(),
                    updatedAt: serverTimestamp()
                });
            },
            { error: 'No se pudo guardar la membresía.' }
        );
        if (!ok) return;
        const summary = `${result.doc.tier} · ${periodLabel(Number(values().amount), values().unit)} · hasta ${fdateMs(result.until)}`;
        toast(`Membresía ${result.extended ? 'extendida' : 'dada'}: ${summary}.`, 'ok');
        logAction(result.extended ? 'membershipExtend' : 'membershipGrant', userTarget(user), [summary, result.doc.note].filter(Boolean).join(' · '));
        membershipDocs?.set(user.id, { ...result.doc });
        closeModal();
        renderUsers();
        renderUserMembership(user, { ...result.doc });
    };
}

async function revokeMembership(user, button) {
    const answer = await confirmDialog({
        title: '¿QUITAR MEMBRESÍA?',
        message: `${user.name || user.email || 'El usuario'} pierde los beneficios desde ya. Las reservas que ya hizo quedan con su precio.`,
        confirmLabel: 'QUITAR',
        danger: true
    });
    if (!answer) return;
    const ref = doc(db, 'memberships', user.id);
    let revoked = null;
    const ok = await withBusy(
        button,
        '...',
        async () => {
            const snap = await getDoc(ref);
            const fresh = snap.exists() ? snap.data() : null;
            const result = buildRevoke({ existing: fresh, adminUid: currentUser.uid });
            if (result.error) throw new Error(result.error);
            await updateDoc(ref, { ...result.doc, updatedAt: serverTimestamp() });
            revoked = { ...fresh, ...result.doc };
        },
        { success: 'Membresía quitada.', error: 'No se pudo quitar la membresía.' }
    );
    if (!ok) return;
    logAction('membershipRevoke', userTarget(user), revoked.tier || '');
    membershipDocs?.set(user.id, revoked);
    renderUsers();
    renderUserMembership(user, revoked);
}

/*
 * ACTIVIDAD: los últimos 200 registros de adminLog (una lectura por
 * registro, solo al abrir la vista o tocar ACTUALIZAR).
 */
let logLoading = false;

async function loadLog() {
    if (logLoading) return;
    logLoading = true;
    $('#logTable').innerHTML = '<tr><td colspan="3">Cargando...</td></tr>';
    try {
        const snap = await getDocs(query(collection(db, 'adminLog'), orderBy('at', 'desc'), limit(200)));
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

function renderLog() {
    if (!logEntries) return;
    const rows = filterLog(logEntries, $('#logSearch').value);
    $('#logCount').textContent =
        rows.length === logEntries.length ? plural(logEntries.length, 'REGISTRO', 'REGISTROS') : `${rows.length} DE ${logEntries.length}`;
    $('#logTable').innerHTML = rows.length
        ? rows
              .map((entry) => {
                  const when = dt(entry.at);
                  const open = entry.targetType === 'reservation' && reservations.some((r) => r.id === entry.targetId);
                  return `<tr${open ? ` class="clickable" data-log-reservation="${esc(entry.targetId)}" tabindex="0"` : ''}><td>${esc(
                      when ? when.toLocaleString('es-HN', { dateStyle: 'short', timeStyle: 'short' }) : '…'
                  )}</td><td>${esc(entry.adminEmail || entry.adminUid || 'N/D')}</td><td>${esc(describeLog(entry))}</td></tr>`;
              })
              .join('')
        : `<tr><td colspan="3">${logEntries.length ? 'No hay registros que coincidan.' : 'Todavía no hay actividad registrada.'}</td></tr>`;
    $$('[data-log-reservation]').forEach((tr) => {
        const open = () => openReservation(tr.dataset.logReservation);
        tr.onclick = open;
        tr.onkeydown = (e) => {
            if (e.key === 'Enter') open();
        };
    });
}

$('#refreshLogBtn').onclick = loadLog;
$('#logSearch').oninput = renderLog;

/*
 * NO-SHOW en el detalle de una reserva aprobada que ya empezó. Queda como
 * campo aparte (noShow) y no como status, así que la reserva sigue en el
 * calendario y en ventas; solo resta un punto de reputación.
 */
function noShowButton(r) {
    if (r.noShow === true) return '<button id="noShowBtn" class="ghost">QUITAR NO-SHOW</button>';
    if (r.status !== 'approved') return '';
    return canMarkNoShow(r)
        ? '<button id="noShowBtn" class="danger">MARCAR NO-SHOW</button>'
        : '<button class="danger" disabled title="Se puede marcar cuando empiece la reserva">MARCAR NO-SHOW</button>';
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
    const ok = await withBusy(button, '...', () => setNoShow(userDeps, r, marking, currentUser.uid), {
        success: marking ? 'Marcada como no-show.' : 'No-show quitado.',
        error: 'No se pudo guardar el no-show.'
    });
    if (!ok) return;
    logAction('noShow', reservationTarget(r), marking ? 'Marcó no-show' : 'Quitó no-show');
    // La reputación cambió: la lista se vuelve a leer la próxima vez.
    userRows = null;
    closeDrawer();
}
