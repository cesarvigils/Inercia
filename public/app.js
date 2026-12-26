/*
 * public/app.js — Correo · Simuladores Inercia
 *
 * Sign-in (Firebase), then one inbox for every @inerciahn.com account:
 * read, search, star, move, delete, reply, forward and send, plus the
 * CUENTAS (mail accounts) and ACTIVIDAD (audit log) views.
 *
 * The server checks the Firebase token and the admin role on every call;
 * hiding things here is only the visible half.
 */

import {
    initializeApp, initializeAuth, browserLocalPersistence,
    signInWithEmailAndPassword, sendPasswordResetEmail, signOut, onIdTokenChanged
} from './vendor/firebase.js';
import { $, h, toast, dialog, fmtDate, fmtFull, fmtSize, person, personFull, debounce } from './ui.js';

/* Public web config (same Firebase project as the admin panel). */
const firebaseApp = initializeApp({
    apiKey: 'AIzaSyCT9pfCG8rEzixrAxCokV-YXJxyTHTcFB0',
    authDomain: 'inerciaapp-e0cc4.firebaseapp.com',
    projectId: 'inerciaapp-e0cc4',
    storageBucket: 'inerciaapp-e0cc4.firebasestorage.app',
    messagingSenderId: '895850354448',
    appId: '1:895850354448:web:e9876bccd5e6d85b2bb795'
});
const auth = initializeAuth(firebaseApp, { persistence: browserLocalPersistence });

const IDLE_LIMIT_MS = 30 * 60_000;
const PAGE = 50;

const UNIFIED = [
    { folder: 'INBOX', label: 'BANDEJA DE ENTRADA' },
    { folder: 'Sent', label: 'ENVIADOS' },
    { folder: 'Junk', label: 'SPAM' },
    { folder: 'Trash', label: 'PAPELERA' }
];

const state = {
    session: null,
    counts: new Map(),       // account -> folders[]
    scope: 'all',            // 'all' or an address
    folder: 'INBOX',         // special name (unified) or folder id (account)
    filter: 'all',
    q: '',
    items: [],
    total: 0,
    unread: 0,
    selected: new Set(),
    current: null,           // open message detail
    expanded: new Set(),
    view: 'mail',
    booted: null,
    lastActivity: Date.now(),
    loading: 0
};

/* =========================================================
   API
   ========================================================= */

class ApiError extends Error {
    constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

async function api(path, { method = 'GET', body, blob = false } = {}) {
    const user = auth.currentUser;
    if (!user) throw new ApiError(401, 'Iniciá sesión.');
    const token = await user.getIdToken();
    const res = await fetch(path, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer'
    });
    if (blob && res.ok) return res.blob();
    let data = {};
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
        const err = new ApiError(res.status, data.error || `Error ${res.status}`, data.code);
        if (res.status === 401) {
            sessionStorage.setItem('correo-msg', data.error || 'Tu sesión terminó. Volvé a iniciar sesión.');
            await signOut(auth);
        }
        throw err;
    }
    return data;
}

const report = (e) => { if (e?.status !== 401) toast(e?.message || 'Algo salió mal.', 'error'); };

/* =========================================================
   AUTH SCREENS
   ========================================================= */

function showScreen(name) {
    $('loginScreen').hidden = name !== 'login';
    $('gateScreen').hidden = name !== 'gate';
    $('appShell').hidden = name !== 'app';
}

function showGate(title, text, logout = false) {
    $('gateTitle').textContent = title;
    $('gateText').textContent = text;
    $('gateLogout').hidden = !logout;
    showScreen('gate');
}

$('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('loginBtn');
    $('loginMessage').hidden = true;
    btn.disabled = true;
    try {
        await signInWithEmailAndPassword(auth, $('loginEmail').value.trim(), $('loginPassword').value);
        $('loginPassword').value = '';
    } catch (err) {
        const code = err?.code || '';
        $('loginMessage').textContent = code === 'auth/too-many-requests'
            ? 'Demasiados intentos. Esperá unos minutos o restablecé tu contraseña.'
            : 'Correo o contraseña incorrectos.';
        $('loginMessage').hidden = false;
    } finally {
        btn.disabled = false;
    }
});

$('resetBtn').addEventListener('click', async () => {
    const email = $('loginEmail').value.trim();
    if (!email) { $('loginEmail').focus(); toast('Escribí tu correo primero.'); return; }
    try { await sendPasswordResetEmail(auth, email); } catch { /* same answer either way */ }
    toast('Si la cuenta existe, te llegará un correo para restablecer la contraseña.', 'ok');
});

$('gateLogout').addEventListener('click', () => signOut(auth));
$('logoutBtn').addEventListener('click', () => signOut(auth));

onIdTokenChanged(auth, async (user) => {
    if (!user) {
        state.booted = null;
        state.session = null;
        const msg = sessionStorage.getItem('correo-msg');
        sessionStorage.removeItem('correo-msg');
        $('loginMessage').textContent = msg || '';
        $('loginMessage').hidden = !msg;
        showScreen('login');
        $('loginEmail').focus();
        return;
    }
    if (state.booted === user.uid) return; // hourly token refresh
    state.booted = user.uid;
    showGate('CORREO', 'Verificando acceso…');
    try {
        state.session = await api('/api/session');
    } catch (e) {
        state.booted = null;
        if (e.status === 403) showGate('SIN ACCESO', `${user.email} no es administrador del panel. Pedí acceso a un administrador.`, true);
        else if (e.status !== 401) showGate('ERROR', e.message, true);
        return;
    }
    startApp();
});

/* idle sign-out */
['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach(ev => addEventListener(ev, () => { state.lastActivity = Date.now(); }, { passive: true }));
setInterval(() => {
    if (auth.currentUser && Date.now() - state.lastActivity > IDLE_LIMIT_MS) {
        sessionStorage.setItem('correo-msg', 'Cerramos tu sesión por 30 minutos de inactividad.');
        signOut(auth);
    }
}, 30_000);

/* =========================================================
   APP START
   ========================================================= */

function startApp() {
    showScreen('app');
    $('userEmail').textContent = state.session.user.email;
    $('accountsNavBtn').hidden = !state.session.features.manageAccounts;
    renderNav();
    setView('mail');
    refreshCounts();
    loadList();
}

/* =========================================================
   NAV
   ========================================================= */

function unreadOf(account, special) {
    return (state.counts.get(account) || [])
        .filter(x => (special === 'INBOX' ? x.id === 'INBOX' : x.special === special))
        .reduce((n, x) => n + x.unread, 0);
}

function totalUnread(special = 'INBOX') {
    let n = 0;
    for (const a of state.session.accounts) n += unreadOf(a.address, special);
    return n;
}

function navButton({ label, count, active, onclick, cls = '' }) {
    return h('button', { class: `nav ${cls} ${active ? 'active' : ''}`, type: 'button', onclick },
        h('span', { class: 'label', text: label }),
        h('span', { class: 'count', text: count ? String(count) : '' }));
}

function renderNav() {
    const unified = $('unifiedNav');
    unified.querySelectorAll('.nav').forEach(n => n.remove());
    for (const u of UNIFIED) {
        unified.append(navButton({
            label: u.label,
            count: u.folder === 'Junk' || u.folder === 'INBOX' ? totalUnread(u.folder) : 0,
            active: state.view === 'mail' && state.scope === 'all' && state.folder === u.folder,
            onclick: () => go('all', u.folder)
        }));
    }

    const accNav = $('accountNav');
    accNav.querySelectorAll('.nav, .account-folders').forEach(n => n.remove());
    for (const a of state.session.accounts) {
        const open = state.expanded.has(a.address);
        const btn = h('button', {
            class: `nav account ${state.view === 'mail' && state.scope === a.address && state.folder === 'INBOX' ? 'active' : ''}`,
            type: 'button', 'aria-expanded': String(open), title: a.address,
            onclick: () => {
                if (state.scope === a.address && state.folder === 'INBOX') {
                    open ? state.expanded.delete(a.address) : state.expanded.add(a.address);
                    renderNav();
                } else {
                    state.expanded.add(a.address);
                    go(a.address, 'INBOX');
                }
            }
        },
        h('span', { class: 'addr', text: a.address }),
        h('span', { class: 'chev', text: '▶' }),
        h('span', { class: 'count', text: unreadOf(a.address, 'INBOX') ? String(unreadOf(a.address, 'INBOX')) : '' }));
        accNav.append(btn);
        if (open) {
            const box = h('div', { class: 'account-folders' });
            for (const f of state.counts.get(a.address) || []) {
                if (f.id === 'INBOX') continue;
                box.append(navButton({
                    label: f.name, cls: 'sub',
                    count: f.special === 'Sent' || f.special === 'Trash' ? 0 : f.unread,
                    active: state.view === 'mail' && state.scope === a.address && state.folder === f.id,
                    onclick: () => go(a.address, f.id)
                }));
            }
            accNav.append(box);
        }
    }

    document.querySelectorAll('#adminNav .nav').forEach(b => b.classList.toggle('active', state.view === b.dataset.view));
    const n = totalUnread('INBOX');
    document.title = `${n ? `(${n}) ` : ''}Correo · Simuladores Inercia`;
}

function folderInfo() {
    if (state.scope === 'all') {
        const u = UNIFIED.find(x => x.folder === state.folder);
        return { special: state.folder, label: u?.label || state.folder };
    }
    const f = (state.counts.get(state.scope) || []).find(x => x.id === state.folder);
    return { special: f?.special || (state.folder === 'INBOX' ? 'INBOX' : null), label: f?.name || state.folder.toUpperCase() };
}

function go(scope, folder) {
    state.scope = scope;
    state.folder = folder;
    state.selected.clear();
    closeReader();
    setView('mail');
    loadList();
    closeSidebar();
}

async function refreshCounts() {
    try {
        const { accounts } = await api('/api/folders');
        state.counts = new Map(accounts.map(a => [a.account, a.folders]));
        renderNav();
    } catch (e) { report(e); }
}

/* =========================================================
   VIEWS
   ========================================================= */

function setView(view) {
    state.view = view;
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${view}`));
    $('mailTopActions').hidden = view !== 'mail';
    if (view === 'mail') {
        const info = folderInfo();
        $('viewEyebrow').textContent = state.scope === 'all' ? 'TODAS LAS CUENTAS' : state.scope;
        $('viewTitle').textContent = info.label;
    } else if (view === 'accounts') {
        $('viewEyebrow').textContent = 'ADMINISTRACIÓN';
        $('viewTitle').textContent = 'CUENTAS DE CORREO';
        loadAccounts();
    } else if (view === 'activity') {
        $('viewEyebrow').textContent = 'REGISTRO';
        $('viewTitle').textContent = 'ACTIVIDAD';
        loadActivity();
    }
    renderNav();
}

document.querySelectorAll('#adminNav .nav').forEach(b => b.addEventListener('click', () => { setView(b.dataset.view); closeSidebar(); }));

/* =========================================================
   MESSAGE LIST
   ========================================================= */

let listToken = 0;

async function loadList({ append = false, silent = false } = {}) {
    const my = ++listToken;
    const offset = append ? state.items.length : 0;
    if (!append && !silent) renderSkeleton();
    const params = new URLSearchParams({
        account: state.scope, folder: state.folder, filter: state.filter,
        q: state.q, offset: String(offset), limit: String(PAGE)
    });
    try {
        const r = await api(`/api/messages?${params}`);
        if (my !== listToken) return;
        state.items = append ? state.items.concat(r.items) : r.items;
        state.total = r.total;
        state.unread = r.unread;
        if (!append) {
            const ids = new Set(state.items.map(m => m.id));
            for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
        }
        renderList();
    } catch (e) {
        if (my === listToken) { $('messageList').replaceChildren(h('li', { class: 'empty-list', text: 'No se pudo cargar.' })); }
        report(e);
    }
}

function renderSkeleton() {
    $('messageList').replaceChildren(...Array.from({ length: 8 }, () =>
        h('li', { class: 'msg skel', 'aria-hidden': 'true' }, h('span'), h('span', { class: 'bar' }), h('span', { class: 'bar short' }))));
    $('listMeta').textContent = '';
}

function renderList() {
    const list = $('messageList');
    const info = folderInfo();
    const sentLike = info.special === 'Sent' || info.special === 'Drafts';
    if (!state.items.length) {
        list.replaceChildren(h('li', { class: 'empty-list', text: state.q ? 'NADA COINCIDE CON TU BÚSQUEDA' : 'NO HAY MENSAJES AQUÍ' }));
    } else {
        list.replaceChildren(...state.items.map(m => {
            const li = h('li', {
                class: `msg ${m.seen ? '' : 'unread'} ${state.current?.id === m.id ? 'active' : ''}`,
                role: 'option', tabindex: '-1', data: { id: m.id },
                onclick: () => openMessage(m.id)
            },
            h('label', { class: 'sel', onclick: (e) => e.stopPropagation() },
                h('input', { type: 'checkbox', checked: state.selected.has(m.id), 'aria-label': 'Seleccionar', onchange: (e) => toggleSelect(m.id, e.target.checked) })),
            h('span', { class: 'who', text: sentLike ? `Para: ${m.to.map(person).join(', ') || '—'}` : person(m.from) }),
            h('span', { class: 'when', text: fmtDate(m.date), title: fmtFull(m.date) }),
            h('span', { class: 'subj', text: m.subject || '(sin asunto)' }),
            h('span', { class: 'snip', text: m.snippet || '' }),
            h('span', { class: 'tags' },
                state.scope === 'all' ? h('span', { class: 'tag', text: m.account.split('@')[0], title: m.account }) : null,
                m.flagged ? h('span', { class: 'tag star', text: '★' }) : null,
                m.hasAttachments ? h('span', { class: 'tag clip', text: 'ADJUNTO' }) : null,
                m.answered ? h('span', { class: 'tag', text: 'RESPONDIDO' }) : null));
            return li;
        }));
    }
    $('listMeta').textContent = state.total
        ? `${state.total} MENSAJE${state.total === 1 ? '' : 'S'}${state.unread ? ` · ${state.unread} SIN LEER` : ''}`
        : '';
    $('loadMore').hidden = state.items.length >= state.total;
    $('emptyFolder').hidden = !(info.special === 'Trash' || info.special === 'Junk') || !state.total;
    $('emptyFolder').textContent = info.special === 'Junk' ? 'VACIAR SPAM' : 'VACIAR PAPELERA';
    document.querySelector('[data-bulk="spam"]').hidden = info.special === 'Junk';
    document.querySelector('[data-bulk="inbox"]').hidden = !(info.special === 'Junk' || info.special === 'Trash');
    renderBulk();
}

function toggleSelect(id, on) {
    on ? state.selected.add(id) : state.selected.delete(id);
    renderBulk();
}

function renderBulk() {
    const n = state.selected.size;
    $('bulkBar').hidden = n === 0;
    $('bulkCount').textContent = `${n} SELECCIONADO${n === 1 ? '' : 'S'}`;
    $('selectAll').checked = n > 0 && n === state.items.length;
    $('selectAll').indeterminate = n > 0 && n < state.items.length;
}

$('selectAll').addEventListener('change', (e) => {
    state.selected = new Set(e.target.checked ? state.items.map(m => m.id) : []);
    renderList();
});

document.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach(x => x.classList.toggle('active', x === b));
    loadList();
}));

$('searchInput').addEventListener('input', debounce((e) => { state.q = e.target.value.trim(); loadList(); }, 300));
$('refreshBtn').addEventListener('click', () => { refreshCounts(); loadList(); });
$('loadMore').addEventListener('click', () => loadList({ append: true }));

$('emptyFolder').addEventListener('click', async () => {
    const info = folderInfo();
    const ok = await dialog({
        eyebrow: 'ELIMINAR PARA SIEMPRE', danger: true, ok: 'VACIAR',
        title: info.special === 'Junk' ? '¿VACIAR SPAM?' : '¿VACIAR PAPELERA?',
        text: `Se borrarán ${state.total} mensaje(s) ${state.scope === 'all' ? 'de todas las cuentas' : `de ${state.scope}`}. No se puede deshacer.`
    });
    if (!ok) return;
    try {
        const targets = state.scope === 'all' ? state.session.accounts.map(a => a.address) : [state.scope];
        let n = 0;
        for (const account of targets) n += (await api('/api/empty', { method: 'POST', body: { account, folder: info.special } })).deleted;
        toast(`${n} mensaje(s) eliminados.`, 'ok');
        closeReader();
        refreshCounts();
        loadList();
    } catch (e) { report(e); }
});

/* bulk actions */
document.querySelectorAll('[data-bulk]').forEach(b => b.addEventListener('click', () => bulk(b.dataset.bulk, [...state.selected])));

async function bulk(kind, ids) {
    if (!ids.length) return;
    const info = folderInfo();
    let body;
    if (kind === 'spam') body = { action: 'move', target: 'Junk' };
    else if (kind === 'inbox') body = { action: 'move', target: 'INBOX' };
    else if (kind === 'delete') {
        const permanent = info.special === 'Trash' || info.special === 'Junk';
        if (permanent) {
            const ok = await dialog({ eyebrow: 'ELIMINAR PARA SIEMPRE', danger: true, ok: 'ELIMINAR', title: `¿ELIMINAR ${ids.length} MENSAJE(S)?`, text: 'Se borran del servidor. No se puede deshacer.' });
            if (!ok) return;
        }
        body = { action: 'delete' };
    } else body = { action: kind };

    try {
        const { results } = await api('/api/actions', { method: 'POST', body: { ...body, ids } });
        const failed = results.filter(r => r.error);
        if (failed.length) toast(`${failed.length} no se pudieron cambiar: ${failed[0].error}`, 'error');
        const leaves = body.action === 'move' || body.action === 'delete';
        if (leaves) {
            const gone = new Set(results.filter(r => !r.error).map(r => r.id));
            const next = state.current && gone.has(state.current.id) ? neighbour(state.current.id) : null;
            state.items = state.items.filter(m => !gone.has(m.id));
            state.total -= gone.size;
            gone.forEach(id => state.selected.delete(id));
            if (state.current && gone.has(state.current.id)) next ? openMessage(next) : closeReader();
            const verb = kind === 'spam' ? 'movido(s) a spam' : kind === 'inbox' ? 'devuelto(s) a la bandeja' : (info.special === 'Trash' || info.special === 'Junk') ? 'eliminado(s)' : 'movido(s) a la papelera';
            toast(`${gone.size} mensaje(s) ${verb}.`, 'ok');
        } else {
            const ok = new Set(results.filter(r => !r.error).map(r => r.id));
            for (const m of state.items) {
                if (!ok.has(m.id)) continue;
                if (kind === 'seen') m.seen = true;
                if (kind === 'unseen') m.seen = false;
                if (kind === 'flag') m.flagged = true;
                if (kind === 'unflag') m.flagged = false;
            }
            if (state.current && ok.has(state.current.id)) {
                if (kind === 'flag' || kind === 'unflag') { state.current.flagged = kind === 'flag'; renderFlag(); }
            }
        }
        renderList();
        refreshCounts();
    } catch (e) { report(e); }
}

function neighbour(id) {
    const i = state.items.findIndex(m => m.id === id);
    if (i === -1) return null;
    return (state.items[i + 1] || state.items[i - 1] || {}).id || null;
}

/* =========================================================
   READER
   ========================================================= */

let openToken = 0;

async function openMessage(id) {
    const my = ++openToken;
    const item = state.items.find(m => m.id === id);
    document.querySelectorAll('.msg').forEach(li => li.classList.toggle('active', li.dataset.id === id));
    $('mailLayout').classList.add('reading');
    $('readerEmpty').hidden = true;
    $('readerBody').hidden = false;
    $('readerSubject').textContent = item?.subject || 'Cargando…';
    $('readerMeta').replaceChildren();
    $('attachments').replaceChildren();
    $('imagesBar').hidden = true;
    $('spamBar').hidden = true;
    $('messageFrame').src = 'about:blank';
    try {
        const m = await api(`/api/message?id=${encodeURIComponent(id)}`);
        if (my !== openToken) return;
        state.current = m;
        if (item && !item.seen) {
            item.seen = true;
            state.unread = Math.max(0, state.unread - 1);
            renderList();
            refreshCounts();
        }
        renderReader();
    } catch (e) {
        if (my === openToken) closeReader();
        report(e);
        if (e.status === 404) loadList({ silent: true });
    }
}

function renderReader() {
    const m = state.current;
    $('readerAccount').textContent = `${m.account} · ${folderLabelFor(m.account, m.folder)}`;
    $('readerSubject').textContent = m.subject || '(sin asunto)';
    const rows = [
        ['DE', [h('b', { text: m.from.name || m.from.address }), m.from.name ? ` <${m.from.address}>` : '']],
        ['PARA', m.to.map(personFull).join(', ') || '—'],
        m.cc.length ? ['CC', m.cc.map(personFull).join(', ')] : null,
        m.replyTo.length && m.replyTo[0].address !== m.from.address ? ['RESPONDER A', m.replyTo.map(personFull).join(', ')] : null,
        ['FECHA', fmtFull(m.date)]
    ].filter(Boolean);
    $('readerMeta').replaceChildren(...rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', {}, ...(Array.isArray(v) ? v : [v]))]));
    $('attachments').replaceChildren(...m.attachments.map(a => h('li', {
        class: 'attachment', title: `Descargar ${a.filename}`, tabindex: '0', role: 'button',
        onclick: () => download(`/api/attachment?id=${encodeURIComponent(m.id)}&index=${a.index}`, a.filename),
        onkeydown: (e) => { if (e.key === 'Enter') e.currentTarget.click(); }
    }, h('span', { class: 'name', text: a.filename }), h('span', { class: 'size', text: fmtSize(a.size) }))));
    $('imagesBar').hidden = !m.remoteImages;
    $('spamBar').hidden = !m.spam;
    $('messageFrame').src = m.render;
    const special = folderSpecial(m.account, m.folder);
    $('spamBtn').textContent = special === 'Junk' ? 'NO ES SPAM' : 'SPAM';
    $('deleteBtn').textContent = special === 'Trash' || special === 'Junk' ? 'ELIMINAR PARA SIEMPRE' : 'ELIMINAR';
    renderFlag();
}

function renderFlag() {
    $('flagBtn').setAttribute('aria-pressed', String(!!state.current?.flagged));
    $('flagBtn').title = state.current?.flagged ? 'Quitar destacado (S)' : 'Destacar (S)';
}

function folderSpecial(account, folder) {
    return (state.counts.get(account) || []).find(f => f.id === folder)?.special || (folder === 'INBOX' ? 'INBOX' : null);
}
function folderLabelFor(account, folder) {
    return (state.counts.get(account) || []).find(f => f.id === folder)?.name || folder.toUpperCase();
}

function closeReader() {
    openToken++;
    state.current = null;
    $('readerBody').hidden = true;
    $('readerEmpty').hidden = false;
    $('messageFrame').src = 'about:blank';
    $('mailLayout').classList.remove('reading');
    document.querySelectorAll('.msg.active').forEach(li => li.classList.remove('active'));
}

$('backBtn').addEventListener('click', closeReader);
$('showImagesBtn').addEventListener('click', () => {
    if (!state.current) return;
    $('messageFrame').src = `${state.current.render}?images=1`;
    $('imagesBar').hidden = true;
});
$('flagBtn').addEventListener('click', () => state.current && bulk(state.current.flagged ? 'unflag' : 'flag', [state.current.id]));
$('unreadBtn').addEventListener('click', async () => {
    if (!state.current) return;
    const id = state.current.id;
    await bulk('unseen', [id]);
    closeReader();
});
$('spamBtn').addEventListener('click', () => {
    if (!state.current) return;
    bulk(folderSpecial(state.current.account, state.current.folder) === 'Junk' ? 'inbox' : 'spam', [state.current.id]);
});
$('deleteBtn').addEventListener('click', () => state.current && bulk('delete', [state.current.id]));
$('rawBtn').addEventListener('click', () => state.current && download(`/api/raw?id=${encodeURIComponent(state.current.id)}`, 'mensaje.eml'));
$('replyBtn').addEventListener('click', () => state.current && openCompose('reply', state.current));
$('replyAllBtn').addEventListener('click', () => state.current && openCompose('replyAll', state.current));
$('forwardBtn').addEventListener('click', () => state.current && openCompose('forward', state.current));

async function download(path, filename) {
    try {
        const blob = await api(path, { blob: true });
        const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
        const a = h('a', { href: url, download: filename, rel: 'noopener' });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) { report(e); }
}

/* =========================================================
   COMPOSE
   ========================================================= */

const compose = { mode: 'new', ref: null, files: [], dirty: false };

function ownAddresses() { return new Set(state.session.accounts.map(a => a.address)); }
const joinAddrs = (list) => list.map(p => (p.name ? `"${p.name.replace(/"/g, '')}" <${p.address}>` : p.address)).join(', ');

function quote(m) {
    const who = m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address;
    const body = (m.text || '').split('\n').map(l => `> ${l}`).join('\n');
    return `\n\n\nEl ${fmtFull(m.date)}, ${who} escribió:\n${body}`;
}

function forwardBlock(m) {
    return '\n\n\n---------- Mensaje reenviado ----------\n' +
        `De: ${personFull(m.from)}\nFecha: ${fmtFull(m.date)}\nAsunto: ${m.subject}\nPara: ${m.to.map(personFull).join(', ')}\n` +
        (m.cc.length ? `CC: ${m.cc.map(personFull).join(', ')}\n` : '') + `\n${m.text || ''}`;
}

function openCompose(mode = 'new', m = null) {
    compose.mode = mode;
    compose.ref = m;
    compose.files = [];
    compose.dirty = false;
    const own = ownAddresses();
    const from = m?.account || (state.scope !== 'all' ? state.scope : state.session.accounts[0]?.address);
    $('cFrom').replaceChildren(...state.session.accounts.map(a => h('option', { value: a.address, text: a.address, selected: a.address === from })));
    let to = '', cc = '', subject = '', body = '';
    if (m && (mode === 'reply' || mode === 'replyAll')) {
        const target = m.replyTo.length ? m.replyTo : [m.from];
        let toList = target.filter(p => !own.has(p.address.toLowerCase()));
        if (!toList.length) toList = m.to; // replying to our own sent mail
        let ccList = [];
        if (mode === 'replyAll') {
            const seen = new Set(toList.map(p => p.address.toLowerCase()));
            ccList = [...m.to, ...m.cc].filter(p => {
                const a = p.address.toLowerCase();
                if (!a || own.has(a) || seen.has(a)) return false;
                seen.add(a);
                return true;
            });
        }
        to = joinAddrs(toList);
        cc = joinAddrs(ccList);
        subject = /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`;
        body = quote(m);
    } else if (m && mode === 'forward') {
        subject = /^(fwd?|rv):/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`;
        body = forwardBlock(m);
    }
    $('cTo').value = to;
    $('cCc').value = cc;
    $('cBcc').value = '';
    $('cSubject').value = subject;
    $('cBody').value = body;
    $('ccRow').hidden = !cc;
    $('bccRow').hidden = true;
    $('fwdAttachRow').hidden = !(mode === 'forward' && m?.attachments.length);
    $('cFwdAttach').checked = true;
    $('composeError').hidden = true;
    $('composeEyebrow').textContent = { new: 'NUEVO MENSAJE', reply: 'RESPUESTA', replyAll: 'RESPUESTA A TODOS', forward: 'REENVÍO' }[mode];
    $('composeTitle').textContent = mode === 'forward' ? 'REENVIAR' : mode === 'new' ? 'REDACTAR' : 'RESPONDER';
    renderComposeFiles();
    $('composeModal').hidden = false;
    (to ? $('cBody') : $('cTo')).focus();
    if (to) $('cBody').setSelectionRange(0, 0);
}

async function closeCompose(force = false) {
    if (!force && compose.dirty) {
        const ok = await dialog({ title: '¿DESCARTAR EL MENSAJE?', text: 'Lo que escribiste se va a perder.', ok: 'DESCARTAR', danger: true });
        if (!ok) return;
    }
    $('composeModal').hidden = true;
    compose.files = [];
}

['cTo', 'cCc', 'cBcc', 'cSubject', 'cBody'].forEach(id => $(id).addEventListener('input', () => { compose.dirty = true; }));
$('ccToggle').addEventListener('click', () => { $('ccRow').hidden = false; $('bccRow').hidden = false; $('cCc').focus(); });
$('composeBtn').addEventListener('click', () => openCompose('new'));
$('composeClose').addEventListener('click', () => closeCompose());
$('discardBtn').addEventListener('click', () => closeCompose());
$('composeModal').addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('dialog').hidden) { e.preventDefault(); closeCompose(); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('composeForm').requestSubmit(); }
});

function renderComposeFiles() {
    const limits = state.session.limits;
    const total = compose.files.reduce((n, f) => n + f.size, 0);
    $('cAttachments').replaceChildren(...compose.files.map((f, i) => h('li', { class: 'attachment' },
        h('span', { class: 'name', text: f.name }),
        h('span', { class: 'size', text: fmtSize(f.size) }),
        h('span', { class: 'x', role: 'button', tabindex: '0', title: 'Quitar', text: '✕', onclick: () => { compose.files.splice(i, 1); renderComposeFiles(); } }))));
    $('composeHint').textContent = compose.files.length ? `${fmtSize(total)} de ${limits.attachmentsMB} MB` : '';
}

$('cFiles').addEventListener('change', (e) => {
    const limits = state.session.limits;
    for (const f of e.target.files) {
        if (compose.files.length >= limits.maxAttachments) { toast(`Máximo ${limits.maxAttachments} adjuntos.`, 'error'); break; }
        const total = compose.files.reduce((n, x) => n + x.size, 0) + f.size;
        if (total > limits.attachmentsMB * 1048576) { toast(`Los adjuntos no pueden pasar de ${limits.attachmentsMB} MB.`, 'error'); break; }
        compose.files.push(f);
        compose.dirty = true;
    }
    e.target.value = '';
    renderComposeFiles();
});

function fileToBase64(file) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(',')[1] || '');
        r.onerror = () => reject(new Error(`No se pudo leer ${file.name}`));
        r.readAsDataURL(file);
    });
}

$('composeForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('composeError');
    err.hidden = true;
    if (!$('cTo').value.trim() && !$('cCc').value.trim() && !$('cBcc').value.trim()) {
        err.textContent = 'Agregá al menos un destinatario.';
        err.hidden = false;
        $('cTo').focus();
        return;
    }
    if (!$('cSubject').value.trim()) {
        const ok = await dialog({ title: '¿ENVIAR SIN ASUNTO?', ok: 'ENVIAR' });
        if (!ok) return;
    }
    const btn = $('sendBtn');
    btn.disabled = true;
    btn.textContent = 'ENVIANDO…';
    try {
        const attachments = await Promise.all(compose.files.map(async f => ({ filename: f.name, contentType: f.type || 'application/octet-stream', data: await fileToBase64(f) })));
        const body = {
            from: $('cFrom').value,
            to: $('cTo').value, cc: $('cCc').value, bcc: $('cBcc').value,
            subject: $('cSubject').value, text: $('cBody').value,
            attachments
        };
        if (compose.ref && (compose.mode === 'reply' || compose.mode === 'replyAll')) body.replyTo = compose.ref.id;
        if (compose.ref && compose.mode === 'forward') { body.forwardOf = compose.ref.id; body.includeOriginalAttachments = $('cFwdAttach').checked; }
        const r = await api('/api/send', { method: 'POST', body });
        toast(`Mensaje enviado a ${r.recipients} destinatario(s).`, 'ok');
        closeCompose(true);
        refreshCounts();
        if (folderInfo().special === 'Sent') loadList({ silent: true });
        else if (compose.ref) loadList({ silent: true });
    } catch (e2) {
        err.textContent = e2.message;
        err.hidden = false;
    } finally {
        btn.disabled = false;
        btn.textContent = 'ENVIAR';
    }
});

/* =========================================================
   ACCOUNTS
   ========================================================= */

async function loadAccounts() {
    const tbody = $('accountsTable');
    tbody.replaceChildren(h('tr', {}, h('td', { colspan: '5', text: 'Cargando…' })));
    try {
        const { accounts, domains } = await api('/api/accounts');
        $('newDomain').replaceChildren(...domains.map(d => h('option', { value: d, text: `@${d}` })));
        tbody.replaceChildren(...accounts.map(a => {
            const pct = a.quotaMB ? Math.min(100, (a.usedMB / a.quotaMB) * 100) : 0;
            return h('tr', {},
                h('td', {}, h('b', { text: a.address })),
                h('td', {}, `${a.usedMB.toFixed(1)} MB`, a.quotaMB ? meter(pct) : null),
                h('td', { text: a.quotaMB ? `${a.quotaMB} MB` : 'ILIMITADA' }),
                h('td', { class: a.suspendedLogin || a.suspendedIncoming ? 'status-bad' : 'status-ok', text: a.suspendedLogin ? 'ACCESO SUSPENDIDO' : a.suspendedIncoming ? 'RECEPCIÓN SUSPENDIDA' : 'ACTIVA' }),
                h('td', { class: 'actions' },
                    h('button', { class: 'mini', type: 'button', text: 'ABRIR', onclick: () => { state.expanded.add(a.address); go(a.address, 'INBOX'); } }),
                    h('button', { class: 'mini', type: 'button', text: 'CONTRASEÑA', onclick: () => changePassword(a.address) }),
                    h('button', { class: 'mini', type: 'button', text: 'CUOTA', onclick: () => changeQuota(a) }),
                    h('button', { class: 'mini danger', type: 'button', text: 'ELIMINAR', onclick: () => deleteAccount(a.address) })));
        }));
        if (!accounts.length) tbody.replaceChildren(h('tr', {}, h('td', { colspan: '5', text: 'No hay cuentas todavía.' })));
    } catch (e) {
        tbody.replaceChildren(h('tr', {}, h('td', { colspan: '5', text: e.message })));
    }
}

// CSSOM, not a style attribute: the page's CSP allows no inline styles.
function meter(pct) {
    const bar = h('i');
    bar.style.width = `${pct.toFixed(1)}%`;
    return h('div', { class: 'meter' }, bar);
}

function randomPassword() {
    const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '-_.!@#%+='];
    const all = sets.join('');
    const pick = (s) => s[crypto.getRandomValues(new Uint32Array(1))[0] % s.length];
    const chars = sets.map(pick);
    while (chars.length < 18) chars.push(pick(all));
    for (let i = chars.length - 1; i > 0; i--) {
        const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
}

$('genPassword').addEventListener('click', async () => {
    const pw = randomPassword();
    $('newPassword').type = 'text';
    $('newPassword').value = pw;
    try { await navigator.clipboard.writeText(pw); toast('Contraseña generada y copiada.', 'ok'); } catch { toast('Contraseña generada. Copiala antes de crear la cuenta.'); }
});

$('newAccountForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
        const r = await api('/api/accounts/create', { method: 'POST', body: { local: $('newLocal').value.trim(), domain: $('newDomain').value, password: $('newPassword').value, quotaMB: $('newQuota').value } });
        toast(`Cuenta ${r.address} creada.`, 'ok');
        $('newLocal').value = '';
        $('newPassword').value = '';
        $('newPassword').type = 'password';
        await reloadSession();
        loadAccounts();
    } catch (err) { report(err); }
});

async function changePassword(address) {
    const pw = await dialog({ eyebrow: address, title: 'NUEVA CONTRASEÑA', text: '12+ caracteres con mayúsculas, minúsculas y números. Los programas de correo conectados con la contraseña anterior van a pedir la nueva.', ok: 'CAMBIAR', input: { type: 'text', value: randomPassword(), autocomplete: 'new-password' } });
    if (!pw) return;
    try {
        await api('/api/accounts/password', { method: 'POST', body: { address, password: pw } });
        try { await navigator.clipboard.writeText(pw); } catch { /* ignore */ }
        toast('Contraseña cambiada (copiada al portapapeles).', 'ok');
    } catch (e) { report(e); }
}

async function changeQuota(a) {
    const v = await dialog({ eyebrow: a.address, title: 'CUOTA (MB)', text: '0 = ilimitada.', ok: 'GUARDAR', input: { type: 'number', value: String(a.quotaMB ?? 0) } });
    if (v === false) return;
    try {
        await api('/api/accounts/quota', { method: 'POST', body: { address: a.address, quotaMB: Number(v) } });
        toast('Cuota actualizada.', 'ok');
        loadAccounts();
    } catch (e) { report(e); }
}

async function deleteAccount(address) {
    const typed = await dialog({ eyebrow: 'ELIMINAR PARA SIEMPRE', danger: true, ok: 'ELIMINAR', title: '¿ELIMINAR LA CUENTA?', text: `Se borra ${address} y todo su correo. Escribí la dirección completa para confirmar.`, input: { type: 'text', placeholder: address } });
    if (!typed) return;
    if (typed.trim().toLowerCase() !== address) { toast('La dirección no coincide.', 'error'); return; }
    try {
        await api('/api/accounts/delete', { method: 'POST', body: { address, confirm: typed.trim().toLowerCase() } });
        toast(`Cuenta ${address} eliminada.`, 'ok');
        await reloadSession();
        loadAccounts();
    } catch (e) { report(e); }
}

async function reloadSession() {
    try {
        state.session = await api('/api/session');
        if (state.scope !== 'all' && !state.session.accounts.some(a => a.address === state.scope)) state.scope = 'all';
        await refreshCounts();
    } catch (e) { report(e); }
}

/* =========================================================
   ACTIVITY
   ========================================================= */

const EVENT_LABEL = {
    session: 'INICIO DE SESIÓN', send: 'ENVÍO', delete: 'ELIMINAR', move: 'MOVER', empty: 'VACIAR',
    attachment: 'ADJUNTO DESCARGADO', raw: 'ORIGINAL DESCARGADO', denied: 'ACCESO DENEGADO',
    'account.create': 'CUENTA CREADA', 'account.delete': 'CUENTA ELIMINADA', 'account.password': 'CONTRASEÑA CAMBIADA', 'account.quota': 'CUOTA CAMBIADA'
};

async function loadActivity() {
    const tbody = $('activityTable');
    tbody.replaceChildren(h('tr', {}, h('td', { colspan: '5', text: 'Cargando…' })));
    try {
        const { events } = await api('/api/activity');
        if (!events.length) { tbody.replaceChildren(h('tr', {}, h('td', { colspan: '5', text: 'Sin actividad todavía.' }))); return; }
        tbody.replaceChildren(...events.map(ev => {
            const { t, event, email, ip, uid, ...rest } = ev;
            void uid;
            const detail = Object.entries(rest).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${v}`).join(' · ');
            return h('tr', {},
                h('td', { text: fmtFull(Date.parse(t)) }),
                h('td', { class: event === 'denied' ? 'status-bad' : '', text: EVENT_LABEL[event] || event.toUpperCase() }),
                h('td', { text: email || '—' }),
                h('td', { class: 'mono', text: detail || '—' }),
                h('td', { class: 'mono', text: ip || '' }));
        }));
    } catch (e) {
        tbody.replaceChildren(h('tr', {}, h('td', { colspan: '5', text: e.message })));
    }
}

/* =========================================================
   MOBILE SIDEBAR, KEYBOARD, AUTO-REFRESH
   ========================================================= */

function closeSidebar() { $('sidebar').classList.remove('open'); $('scrim').hidden = true; }
$('menuBtn').addEventListener('click', () => { $('sidebar').classList.add('open'); $('scrim').hidden = false; });
$('scrim').addEventListener('click', closeSidebar);

function move(delta) {
    if (!state.items.length) return;
    const i = state.current ? state.items.findIndex(m => m.id === state.current.id) : -1;
    const next = state.items[Math.max(0, Math.min(state.items.length - 1, i + delta))];
    if (next) {
        openMessage(next.id);
        document.querySelector(`.msg[data-id="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' });
    }
}

addEventListener('keydown', (e) => {
    if ($('appShell').hidden || !$('composeModal').hidden || !$('dialog').hidden) return;
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) {
        if (e.key === 'Escape') t.blur();
        return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || state.view !== 'mail') return;
    const k = e.key;
    if (k === 'c') { e.preventDefault(); openCompose('new'); }
    else if (k === '/') { e.preventDefault(); $('searchInput').focus(); }
    else if (k === 'j') move(1);
    else if (k === 'k') move(-1);
    else if (k === 'Escape') closeReader();
    else if (!state.current) return;
    else if (k === 'r') { e.preventDefault(); openCompose('reply', state.current); }
    else if (k === 'a') { e.preventDefault(); openCompose('replyAll', state.current); }
    else if (k === 'f') { e.preventDefault(); openCompose('forward', state.current); }
    else if (k === 's') bulk(state.current.flagged ? 'unflag' : 'flag', [state.current.id]);
    else if (k === 'u') $('unreadBtn').click();
    else if (k === '#' || k === 'Delete') bulk('delete', [state.current.id]);
});

setInterval(() => {
    if (!state.session || document.hidden || $('appShell').hidden) return;
    refreshCounts();
    if (state.view === 'mail' && state.items.length <= PAGE && !state.selected.size) loadList({ silent: true });
}, 60_000);
document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state.session && !$('appShell').hidden) { refreshCounts(); if (state.view === 'mail') loadList({ silent: true }); }
});
