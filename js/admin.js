/*
 * Panel de administración: arranque. Acá solo está el login, los
 * listeners de Firestore, la navegación entre vistas, el teclado y los
 * avisos. Cada vista vive en su archivo:
 *
 *   js/resumen-view.js      RESUMEN (hoy, pendientes, plata del mes)
 *   js/use-view.js          UTILIZACIÓN DE RIGS (contadores, en RESUMEN y RIGS)
 *   js/reservas-view.js     RESERVAS (calendario, búsqueda, detalle, formularios)
 *   js/solicitudes-view.js  SOLICITUDES
 *   js/rigs-view.js         RIGS
 *   js/ventas-view.js       VENTAS (ventas, ocupación, productos)
 *   js/gastos-view.js       GASTOS (del mes, por categoría, gastos fijos)
 *   js/inventario-view.js   INVENTARIO (equipo, repuestos, limpieza, para vender)
 *   js/usuarios-view.js     USUARIOS (perfil, historial, membresías)
 *   js/access-view.js      ACCESOS (tarjetas RFID, equipo y visitas)
 *   js/promos-view.js       PROMOS
 *   js/refunds-view.js      REEMBOLSOS (PayPal, efectivo, transferencia)
 *   js/config-view.js       CONFIGURACIÓN (precios, horario, bot, bloqueos)
 *   js/actividad-view.js    ACTIVIDAD
 *
 * Lo compartido (Firestore, estado, modal, panel lateral, registro de
 * ACTIVIDAD) está en js/panel.js, y los formatos en js/format.js. La
 * lógica pura de cada vista está en su *-logic.js, con pruebas en tests/.
 */

import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';

import { manageAccess, setupAccess } from './access-view.js';
import { forgetLog, loadLog, logLoaded, setupLog } from './actividad-view.js';
import { noticeItems, resetAlerts, setupAlerts, updateTitle } from './alerts.js';
import { createBotPanel } from './bot-panel.js';
import { watchBotStatus } from './bot-status.js';
import { addDays, pendingCount, weekDates } from './calendar-logic.js';
import { sortRequests } from './change-request-logic.js';
import { plural } from './format.js';
import { forgetExpenses, onFixedChanged, openMonth, renderExpenses, setupExpenses } from './gastos-view.js';
import { loadSettings, renderLockdowns, setupConfig } from './config-view.js';
import {
    $,
    $$,
    auth,
    closeModal,
    drawer,
    fs,
    handleEscape,
    hooks,
    localMidnight,
    logAction,
    mergeById,
    modal,
    modalOpen,
    readPref,
    setupModal,
    state,
    today,
    writePref
} from './panel.js';
import { renderPromos, setPromotions, setupPromos } from './promos-view.js';
import {
    refreshLooks,
    calendarStart,
    hideSearch,
    openEditReservation,
    openMarkPaid,
    openNewReservation,
    openPendingList,
    openReservation,
    pendingFromToday,
    renderApproveAll,
    renderCalendar,
    renderPendingList,
    renderSearch,
    searchText,
    setupCalendar,
    shiftCalendar
} from './reservas-view.js';
import { renderRefunds, selectRefund, setupRefunds } from './refunds-view.js';
import { forgetInventory, renderInventory, setupInventory } from './inventario-view.js';
import { renderSummary, setupSummary } from './resumen-view.js';
import { noteBotVersion } from './bot-messages-view.js';
import { splitInventory } from './pc-logic.js';
import { liveSessions } from './use-logic.js';
import { followReservation, openStart, renderUse, setupUse } from './use-view.js';
import { readPrices } from './settings-logic.js';
import { renderRigs, setupRigs } from './rigs-view.js';
import { renderChangeRequests, setupChangeRequests } from './solicitudes-view.js';
import { confirmDialog, isConfirmOpen, toast, toastError, withBusy } from './ui.js';
import { forgetUserDirectory } from './user-directory.js';
import { canSeeView, isAdminRole, roleOf } from './roles.js';
import { manageRigControl } from './rig-control.js';
import { manageServers } from './servers.js';
import { forgetUserRows, forgetUsers, loadUsers, openUserHistory, setupUsers, usersLoaded } from './usuarios-view.js';
import { setupPhoneTables } from './phone-tables.js';
import { forgetSalesData, loadHeatmap, onProductsChanged, renderSales, salesRange, setupSales } from './ventas-view.js';

const loginScreen = $('#loginScreen');
const adminShell = $('#adminShell');
const loginForm = $('#loginForm');
const loginMessage = $('#loginMessage');

/* =========================================================
   LO QUE UNA VISTA LE OFRECE A OTRA
   ========================================================= */

Object.assign(hooks, {
    showView: (view) => showView(view),
    activeView: () => activeView(),
    openReservation,
    openNewReservation,
    openEditReservation,
    openMarkPaid,
    openStart,
    onReservationEdited: followReservation,
    openRefund: (id) => {
        showView('reembolsos');
        selectRefund(id);
    },
    openPending: openPendingList,
    openUserHistory,
    onLogged: () => {
        // La lista se vuelve a leer al abrir ACTIVIDAD (o ya, si está abierta).
        forgetLog();
        if (activeView() === 'actividad') loadLog();
    },
    onReputationChanged: forgetUserRows,
    onSettingsChanged: () => {
        renderRigs();
        renderCalendar();
        renderPromos();
    },
    ensureYearArchive: ({ ifNeeded = false } = {}) => {
        if (ifNeeded) {
            maybeLoadArchive();
            return yearArchiveLoading;
        }
        return ensureYearArchive();
    }
});

setupModal();
// Una reserva que termina cambia de color sola.
setInterval(() => { if (state.currentUser && !document.hidden) refreshLooks(); }, 30_000);
setupCalendar();
setupChangeRequests();
setupRigs();
setupSales();
setupExpenses();
setupInventory();
setupAccess();
setupSummary();
setupUse();
setupPhoneTables();
setupUsers();
setupConfig();
setupLog();
setupAlerts();
setupRefunds({ currentUser: () => state.currentUser });
setupPromos({
    firestore: fs,
    getSettings: () => state.settings,
    setSettings: (patch) => {
        state.settings = { ...state.settings, ...patch };
    },
    prices: () => readPrices(state.settings),
    today,
    modal: (html) => modal(html),
    closeModal,
    confirmDialog,
    withBusy,
    toast,
    toastError,
    log: logAction
});

const botPanel = createBotPanel({
    db: fs.db,
    fs,
    getReservations: () => state.reservations,
    today,
    userEmail: () => state.currentUser?.email || '',
    modal,
    toast,
    confirmDialog,
    withBusy
});
$('#botStatus').onclick = () => botPanel.open();

$('#drawerClose').onclick = () => drawer.close();
$('#drawerBackdrop').onclick = () => drawer.close();

/* =========================================================
   LOGIN
   ========================================================= */

/* Rol del panel (js/roles.js): 'admin', 'worker' o null (sin acceso). */
async function authorized(u) {
    if (!u) return null;
    const s = await fs.getDoc(fs.doc(fs.db, 'adminUsers', u.uid));
    return s.exists() ? roleOf(s.data()) : null;
}

function applyRole(role) {
    state.role = role;
    document.body.classList.toggle('role-worker', role === 'worker');
    $$('.nav').forEach((button) => (button.hidden = !canSeeView(role, button.dataset.view)));
    $('#botStatus').hidden = !isAdminRole(role);
}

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
        manageServers(false);
        manageRigControl(false);
        manageAccess(false);
        stopListening();
        state.currentUser = null;
        // Al cerrar sesión no queda nada de clientes en memoria ni en este navegador.
        forgetUsers();
        forgetUserDirectory();
        forgetLog();
        forgetSalesData();
        forgetExpenses();
        forgetInventory();
        state.extraReservations.clear();
        resetAlerts();
        drawer.close();
        closeModal();
        adminShell.hidden = true;
        loginScreen.hidden = false;
        state.role = null;
        return;
    }
    const role = await authorized(u);
    if (!role) {
        await signOut(auth);
        return;
    }
    applyRole(role);
    state.currentUser = u;
    $('#adminEmail').textContent = u.email || u.uid;
    loginScreen.hidden = true;
    adminShell.hidden = false;
    listen();
    showView(activeView(), { updateHash: false });
});

/* =========================================================
   NAVEGACIÓN

   La vista abierta queda en la URL (#ventas) y en el navegador, así que
   recargar vuelve a la misma pantalla. La barra de arriba muestra el
   título de la vista y sus botones (antes cada vista repetía su propio
   título debajo).
   ========================================================= */

const VIEWS = $$('.nav').map((b) => b.dataset.view);

function loadViewData(view) {
    if (!state.currentUser) return;
    manageServers(view === 'servidores' && isAdminRole(state.role));
    manageRigControl(view === 'rigs' && isAdminRole(state.role));
    manageAccess(view === 'accesos' && isAdminRole(state.role));
    if (view === 'usuarios' && !usersLoaded()) loadUsers();
    if (view === 'actividad' && !logLoaded()) loadLog();
    if (view === 'ventas') loadHeatmap({ ifNeeded: true });
    if (view === 'gastos') openMonth();
    if (view === 'resumen') renderSummary();
}

function showView(view, { updateHash = true } = {}) {
    if (!VIEWS.includes(view)) view = 'reservas';
    if (view !== activeView()) window.scrollTo(0, 0);
    if (state.role && !canSeeView(state.role, view)) view = 'reservas';
    const button = $(`.nav[data-view="${view}"]`);
    $$('.nav').forEach((x) => x.classList.toggle('active', x === button));
    button.scrollIntoView({ block: 'nearest', inline: 'center' });
    $$('.view').forEach((x) => x.classList.toggle('active', x.id === `view-${view}`));
    $$('[data-view-actions]').forEach((group) => (group.hidden = group.dataset.viewActions !== view));
    $('#viewTitle').textContent = button.dataset.title;
    $('#viewEyebrow').textContent = button.dataset.eyebrow || 'PANEL DE CONTROL';
    writePref('admin:view', view);
    if (updateHash && location.hash !== `#${view}`) history.replaceState(null, '', `#${view}`);
    loadViewData(view);
    maybeLoadArchive();
}

const activeView = () => $('.nav.active')?.dataset.view;

$$('.nav').forEach((b) => (b.onclick = () => showView(b.dataset.view)));
window.addEventListener('hashchange', () => showView(location.hash.slice(1), { updateHash: false }));
showView(location.hash.slice(1) || readPref('admin:view', 'resumen'));

/* =========================================================
   TECLADO

   Esc cierra lo que esté arriba (confirmación, modal, panel lateral,
   resultados de búsqueda). Fuera de un campo de texto:
     ← →  cambian de día (o de semana) en RESERVAS
     /    busca una reserva
     N    nueva reserva
   ========================================================= */

const typing = (target) => target instanceof Element && Boolean(target.closest('input, select, textarea, [contenteditable]'));

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        if (handleEscape()) return;
        if (drawer.isOpen()) return drawer.close();
        hideSearch();
        return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || typing(e.target)) return;
    if (!state.currentUser || isConfirmOpen() || modalOpen()) return;

    if (e.key === '/') {
        e.preventDefault();
        drawer.close();
        if (activeView() !== 'reservas') showView('reservas');
        $('#resSearch').focus();
        return;
    }
    if ((e.key === 'n' || e.key === 'N') && !e.shiftKey) {
        e.preventDefault();
        $('#newReservationBtn').click();
        return;
    }
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.shiftKey || activeView() !== 'reservas' || drawer.isOpen()) return;
    e.preventDefault();
    shiftCalendar(e.key === 'ArrowLeft' ? -1 : 1);
});

/* =========================================================
   FIRESTORE

   Cada onSnapshot cobra una lectura por documento al conectarse, y la
   caché local solo evita releer si el panel se reabre dentro de ~30
   minutos. Antes reservas y ventas se escuchaban desde el 1 de enero y
   llegó a ~2 millones de lecturas diarias.

   En vivo solo va lo que usan RESERVAS y los filtros DÍA / SEMANA / MES
   de VENTAS: desde el inicio del mes o de la semana (lo que sea antes)
   menos LIVE_MARGIN_DAYS, y todo lo futuro. Los meses anteriores del año
   se leen UNA vez por carga, con getDocs, solo cuando algo los necesita
   (ver maybeLoadArchive). El rango PERSONALIZADO de VENTAS lee aparte lo
   que cae antes de liveStart.

   listen() puede volver a llamarse si alguien cierra sesión y vuelve a
   entrar sin recargar; stopListening() suelta los listeners anteriores
   para no duplicarlos.
   ========================================================= */

const LIVE_MARGIN_DAYS = 7;

let unsubscribers = [];
let liveReservations = [];
let liveSales = [];
let yearArchive = null;
let yearArchiveLoading = null;
let dataGeneration = 0;

function stopListening() {
    unsubscribers.forEach((unsubscribe) => unsubscribe());
    unsubscribers = [];
    state.reservationsLoaded = false;
    dataGeneration++;
    liveReservations = [];
    liveSales = [];
    yearArchive = null;
    yearArchiveLoading = null;
    state.reservations = [];
    state.sales = [];
    state.expenses = [];
    state.fixedExpenses = [];
    state.expensesLoaded = false;
    state.expensesError = '';
    state.inventory = [];
    state.pcs = [];
    state.pcPlan = null;
    state.inventoryLoaded = false;
    state.inventoryError = '';
    state.changeRequests = [];
    state.sessions = [];
    state.allSessions = [];
    state.sessionsError = '';
}

const yearStartDate = () => `${today().slice(0, 4)}-01-01`;

function computeLiveStart() {
    const t = today();
    const monthStart = `${t.slice(0, 8)}01`;
    const weekStart = weekDates(t)[0];
    return addDays(monthStart < weekStart ? monthStart : weekStart, -LIVE_MARGIN_DAYS);
}

function rebuildData() {
    state.reservations = mergeById(yearArchive?.reservations || [], liveReservations);
    state.sales = mergeById(yearArchive?.sales || [], liveSales);
    rebuildSessions();
}

function rebuildSessions() {
    state.sessions = state.reservationsLoaded ? liveSessions(state.allSessions, state.reservations, state.liveStart) : state.allSessions;
}

function renderReservationData() {
    renderCalendar();
    renderChangeRequests();
    renderSales();
    renderExpenses();
    renderInventory();
    renderSummary();
    renderUse();
    renderRefunds(state.reservations);
    renderPendingBadge();
    renderPendingList();
    renderRigs();
    botPanel.refresh();
}

/*
 * Lo que espera respuesta: el número en RESERVAS, APROBAR PENDIENTES, el
 * título de la pestaña y los avisos de reservas nuevas.
 */
function renderPendingBadge() {
    const n = pendingCount(state.reservations, today());
    const badge = $('#pendingBadge');
    badge.textContent = n;
    badge.hidden = n === 0;
    badge.title = plural(n, 'reserva pendiente', 'reservas pendientes');
    renderApproveAll();
    updateTitle(n + state.changeRequests.length);
    if (state.reservationsLoaded) {
        noticeItems('pending', pendingFromToday(), {
            onOpen: (r) => {
                showView('reservas');
                openReservation(r.id);
            }
        });
    }
}

/*
 * Meses del año en curso anteriores a liveStart: una sola lectura por
 * carga del panel. Devuelve la promesa en curso (o null si no hay nada
 * que leer) para quien necesite esperarla.
 */
function ensureYearArchive() {
    if (yearArchive) return null;
    if (yearArchiveLoading) return yearArchiveLoading;
    if (!state.currentUser || !state.liveStart) return null;
    const from = yearStartDate();
    if (state.liveStart <= from) {
        yearArchive = { reservations: [], sales: [] };
        return null;
    }
    const generation = dataGeneration;
    const until = state.liveStart;
    yearArchiveLoading = Promise.all([
        fs.getDocs(fs.query(fs.collection(fs.db, 'reservations'), fs.where('date', '>=', from), fs.where('date', '<', until))),
        isAdminRole(state.role)
            ? fs.getDocs(
                  fs.query(
                      fs.collection(fs.db, 'sales'),
                      fs.where('createdAt', '>=', localMidnight(from)),
                      fs.where('createdAt', '<', localMidnight(until))
                  )
              )
            : Promise.resolve({ docs: [] })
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
            if (searchText().length >= 2) renderSearch();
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
    if (!state.liveStart || yearArchive || yearArchiveLoading) return;
    const view = activeView();
    if (
        view === 'reembolsos' ||
        (view === 'ventas' && salesRange() === 'year') ||
        (view === 'reservas' && calendarStart() < state.liveStart) ||
        searchText().length >= 2
    ) {
        ensureYearArchive();
    }
}

const listenError = (label) => (error) => {
    console.error(`[${label}]`, error);
    toast(`No se pudo cargar ${label.toLowerCase()}.`, 'error');
};

const docsOf = (snapshot) => snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));

function listen() {
    stopListening();
    state.liveStart = computeLiveStart();
    const on = (ref, next, label, onError = listenError(label)) => unsubscribers.push(fs.onSnapshot(ref, next, onError));

    on(
        fs.query(fs.collection(fs.db, 'reservations'), fs.where('date', '>=', state.liveStart)),
        (s) => {
            liveReservations = docsOf(s);
            state.reservationsLoaded = true;
            rebuildData();
            renderReservationData();
        },
        'RESERVAS'
    );
    // SOLICITUDES: solo las pendientes (pocas); las resueltas quedan en ACTIVIDAD.
    on(
        fs.query(fs.collection(fs.db, 'changeRequests'), fs.where('status', '==', 'pending')),
        (s) => {
            state.changeRequests = sortRequests(docsOf(s));
            renderChangeRequests();
            renderSummary();
            updateTitle(pendingCount(state.reservations, today()) + state.changeRequests.length);
            noticeItems('requests', state.changeRequests, { onOpen: () => showView('solicitudes') });
        },
        'SOLICITUDES'
    );
    on(
        fs.collection(fs.db, 'rigs'),
        (s) => {
            state.rigs = docsOf(s).sort((a, b) => (a.order || 99) - (b.order || 99));
            renderRigs();
            renderCalendar();
            renderSummary();
            renderUse();
        },
        'RIGS'
    );
    // UTILIZACIÓN DE RIGS: los contadores abiertos (aunque sean de ayer) y los de hoy.
    const sessions = { open: [], day: [] };
    for (const [key, filter] of [['open', fs.where('endedAt', '==', null)], ['day', fs.where('date', '>=', today())]]) {
        on(
            fs.query(fs.collection(fs.db, 'sessions'), filter),
            (s) => {
                sessions[key] = docsOf(s);
                // Uno que se acaba de terminar puede llegar antes por un lado que por el otro.
                const ended = new Set(sessions.day.filter((x) => x.endedAt).map((x) => x.id));
                state.allSessions = mergeById(sessions.open.filter((x) => !ended.has(x.id)), sessions.day);
                rebuildSessions();
                refreshLooks();
                renderUse();
                renderSummary();
            },
            'CONTADORES',
            (error) => {
                console.error('[CONTADORES]', error);
                state.sessionsError = error?.code || 'error';
                renderUse();
            }
        );
    }
    // VENTAS, PRODUCTOS y el bot: solo admin (las reglas tampoco dejan).
    const admin = isAdminRole(state.role);
    if (admin) on(
        fs.query(fs.collection(fs.db, 'sales'), fs.where('createdAt', '>=', localMidnight(state.liveStart))),
        (s) => {
            liveSales = docsOf(s);
            rebuildData();
            renderSales();
            renderExpenses();
            renderSummary();
        },
        'VENTAS'
    );
    if (admin) {
        const failed = (error) => {
            console.error('[GASTOS]', error);
            state.expensesError = error?.code || 'error';
            renderExpenses();
        };
        on(
            fs.query(fs.collection(fs.db, 'expenses'), fs.where('date', '>=', state.liveStart)),
            (s) => {
                state.expenses = docsOf(s);
                state.expensesLoaded = true;
                renderExpenses();
                renderSummary();
            },
            'GASTOS',
            failed
        );
        on(
            fs.collection(fs.db, 'fixedExpenses'),
            (s) => {
                state.fixedExpenses = docsOf(s);
                onFixedChanged();
                renderSummary();
            },
            'GASTOS FIJOS',
            failed
        );
        on(
            fs.collection(fs.db, 'inventory'),
            (s) => {
                const { items, pcs, plan } = splitInventory(docsOf(s));
                Object.assign(state, { inventory: items, pcs, pcPlan: plan });
                state.inventoryLoaded = true;
                renderInventory();
                renderSummary();
            },
            'INVENTARIO',
            (error) => {
                console.error('[INVENTARIO]', error);
                state.inventoryError = error?.code || 'error';
                renderInventory();
            }
        );
    }
    // PROMOS: pocas y cambian poco; las usa también el precio de las reservas.
    on(
        fs.collection(fs.db, 'promotions'),
        (s) => setPromotions(docsOf(s)),
        'PROMOS',
        (error) => {
            console.error('[PROMOS]', error);
            setPromotions([], error);
        }
    );
    if (admin) on(
        fs.collection(fs.db, 'products'),
        (s) => {
            state.products = docsOf(s).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
            onProductsChanged();
        },
        'PRODUCTOS'
    );
    on(
        fs.query(fs.collection(fs.db, 'availabilityLockdowns'), fs.orderBy('date', 'asc')),
        (s) => {
            state.lockdowns = docsOf(s);
            renderLockdowns();
            renderCalendar();
        },
        'BLOQUEOS'
    );
    if (admin) unsubscribers.push(
        watchBotStatus(
            $('#botStatus'),
            (onData, onError) =>
                fs.onSnapshot(
                    fs.doc(fs.db, 'settings', 'botStatus'),
                    (snapshot) => onData(snapshot.exists() ? snapshot.data() : null),
                    (error) => {
                        console.error('[BOT]', error);
                        onError(error);
                    }
                ),
            (data) => {
                botPanel.update(data);
                noteBotVersion(data?.version);
            }
        )
    );
    loadSettings();
    maybeLoadArchive();
}
