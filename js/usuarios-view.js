/*
 * USUARIOS: las cuentas registradas con su reputación y membresía. La
 * lista de cuentas sale de js/user-directory.js (se lee entera una vez y
 * después solo lo nuevo); las reservas que restan puntos se leen al abrir
 * la vista o con ACTUALIZAR. Tocar una fila abre el perfil en el panel
 * lateral: historial de todos los años, membresía y NUEVA RESERVA a su
 * nombre.
 */

import { fdate, fdateMs, ftime, money, plural, statusLabel, toDate } from './format.js';
import { esc } from './html-safety.js';
import { MANUAL_TIERS, PERIOD_UNITS, buildGrant, buildRevoke, expiringSoon, membershipState, periodLabel } from './membership-admin.js';
import {
    $,
    $$,
    closeModal,
    contactLinksHtml,
    drawer,
    fs,
    hooks,
    logAction,
    modal,
    rememberReservations,
    state,
    today
} from './panel.js';
import { netTotal } from './refund-logic.js';
import { loadMembershipDocs, loadUserDirectory, rememberMembership } from './user-directory.js';
import { MAX_REPUTATION, calendarStatus, filterUserRows, loadUserReputation } from './user-reputation.js';
import { confirmDialog, toast, withBusy } from './ui.js';

let userRows = null;
let membershipDocs = null;
let usersLoading = false;

export const usersLoaded = () => Boolean(userRows);

/* La reputación cambió (rechazo, no-show): se vuelve a leer al abrir USUARIOS. */
export function forgetUserRows() {
    userRows = null;
    if (hooks.activeView() === 'usuarios' && state.currentUser) loadUsers();
}

export function forgetUsers() {
    userRows = null;
    membershipDocs = null;
}

const userMembership = (u) => membershipState(membershipDocs?.get(u.id) || null);
const shortDate = (value) => toDate(value)?.toLocaleDateString('es-HN') || 'N/D';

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

/* force: ACTUALIZAR relee todas las cuentas y membresías. */
export async function loadUsers({ force = false } = {}) {
    if (usersLoading) return;
    usersLoading = true;
    $('#usersTable').innerHTML = '<tr><td colspan="8">Cargando usuarios...</td></tr>';
    try {
        const [users, memberships] = await Promise.all([loadUserDirectory(fs, { force }), loadMembershipDocs(fs, { force })]);
        membershipDocs = memberships;
        userRows = await loadUserReputation(fs, { users });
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

export function renderUsers() {
    if (!userRows) return;
    const membersOnly = $('#membersOnly').checked;
    const rows = filterUserRows(userRows, $('#userSearch').value).filter((u) => !membersOnly || userMembership(u).active);
    $('#userCount').textContent =
        rows.length === userRows.length ? `${userRows.length} USUARIOS` : `${rows.length} DE ${userRows.length} USUARIOS`;
    $('#usersTable').innerHTML = rows.length
        ? rows
              .map(
                  (u) =>
                      `<tr class="clickable" data-user="${esc(u.id)}" tabindex="0"><td>${esc(u.name || 'N/D')}</td><td>${esc(u.email || 'N/D')}</td><td>${esc(u.phone || 'N/D')}</td><td>${esc(shortDate(u.createdAt))}</td><td>${u.rejected}</td><td>${u.noShows}</td><td><strong class="rep rep-${u.reputation}">${u.reputation}/${MAX_REPUTATION}</strong></td><td class="member-cell">${membershipCell(u)}</td></tr>`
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

export function setupUsers() {
    $('#refreshUsersBtn').onclick = () => loadUsers({ force: true });
    $('#userSearch').oninput = renderUsers;
    $('#membersOnly').onchange = renderUsers;
}

/*
 * Perfil de un usuario: sus reservas de todos los años, por uid (las del
 * sitio y las del panel vinculadas a su cuenta) y por correo (las manuales
 * viejas se guardaban sin uid). Todas se pueden abrir, también las de años
 * anteriores.
 */
export async function openUserHistory(user) {
    if (!user) return;
    drawer.reservationId = null;
    $('#reservationDetail').innerHTML = `
        <span class="eyebrow">USUARIO</span>
        <h2>${esc(user.name || user.email || 'Sin nombre')}</h2>
        <div class="detail-grid">
            ${[
                ['CORREO', user.email],
                ['TELÉFONO', user.phone],
                ['REGISTRO', user.createdAt ? shortDate(user.createdAt) : ''],
                ['REPUTACIÓN', user.reputation != null ? `${user.reputation}/${MAX_REPUTATION}` : '']
            ]
                .map((x) => `<div class="detail"><span>${x[0]}</span><strong>${esc(x[1] || 'N/D')}</strong></div>`)
                .join('')}
        </div>
        <div class="actions"><button id="userNewReservation" class="primary" type="button">NUEVA RESERVA A SU NOMBRE</button></div>
        ${contactLinksHtml({ phone: user.phone, email: user.email })}
        <h3 class="history-title">MEMBRESÍA</h3>
        <div id="userMembership" class="member-box">Cargando...</div>
        <div id="userStats" class="detail-grid"></div>
        <h3 class="history-title">RESERVAS</h3>
        <div id="userHistory" class="user-history">Cargando...</div>
    `;
    drawer.open('user');
    $('#userNewReservation').onclick = () =>
        hooks.openNewReservation({ customer: { id: user.id, name: user.name, email: user.email, phone: user.phone } });
    loadUserMembership(user);

    try {
        const reservationsRef = fs.collection(fs.db, 'reservations');
        const queries = [fs.getDocs(fs.query(reservationsRef, fs.where('uid', '==', user.id)))];
        if (user.email) queries.push(fs.getDocs(fs.query(reservationsRef, fs.where('customer.email', '==', user.email))));
        const snaps = await Promise.all(queries);
        const list = [...new Map(snaps.flatMap((s) => s.docs).map((d) => [d.id, { id: d.id, ...d.data() }])).values()].sort(
            (a, b) => String(b.date).localeCompare(String(a.date)) || String(b.time).localeCompare(String(a.time))
        );
        rememberReservations(list);
        const box = $('#userHistory');
        if (!box) return;
        const approved = list.filter((r) => r.status === 'approved');
        const spent = approved.reduce((s, r) => s + netTotal(r), 0);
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
                      (r) => `<button type="button" class="history-item" data-history="${esc(r.id)}">
                        <i class="dot ${esc(calendarStatus(r))}"></i>
                        <span><strong>${esc(fdate(r.date))} · ${esc(ftime(r.time))} · ${esc(r.duration || 1)} H</strong><small>${esc(r.code || r.id)} · ${esc(statusLabel(r))} · ${money(r.pricing?.total ?? r.total)}${
                            r.confirmation?.rejectionReason ? ` · ${esc(r.confirmation.rejectionReason)}` : ''
                        }</small></span>
                    </button>`
                  )
                  .join('')}`
            : '<p class="history-summary">Sin reservas.</p>';
        $$('[data-history]').forEach((b) => (b.onclick = () => hooks.openReservation(b.dataset.history)));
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
        const snap = await fs.getDoc(fs.doc(fs.db, 'memberships', user.id));
        existing = snap.exists() ? snap.data() : null;
        rememberMembership(user.id, existing);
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

function afterMembershipChange(user, data) {
    rememberMembership(user.id, data);
    membershipDocs?.set(user.id, data);
    renderUsers();
    renderUserMembership(user, data);
}

function openGrantMembership(user, existing) {
    const current = membershipState(existing);
    const extending = current.active && current.source === 'manual';
    modal(`
        <span class="eyebrow">MEMBRESÍA</span>
        <h2>${extending ? 'EXTENDER' : 'DAR'} MEMBRESÍA</h2>
        <p class="settings-description">${esc(user.name || user.email || 'Usuario')}${
            extending ? ` · ${esc(current.label)} hasta ${esc(fdateMs(current.until))}. El tiempo se suma desde ese día.` : ''
        }</p>
        <form id="grantForm">
            <label>NIVEL<select id="gTier">${MANUAL_TIERS.map(
                (t) => `<option value="${t}" ${t === (current.tier || 'Gold') ? 'selected' : ''}>${t.toUpperCase()}</option>`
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
        adminUid: state.currentUser.uid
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
        const ref = fs.doc(fs.db, 'memberships', user.id);
        let result = null;
        const ok = await withBusy(
            $('#grantForm button[type="submit"]'),
            'GUARDANDO...',
            async () => {
                // Se vuelve a leer: pudo suscribirse por PayPal mientras tanto.
                const snap = await fs.getDoc(ref);
                const fresh = snap.exists() ? snap.data() : null;
                result = buildGrant({ ...values(), existing: fresh });
                if (result.error) throw new Error(result.error);
                const keepGrantedAt = result.extended && fresh?.grantedAt;
                await fs.setDoc(ref, {
                    ...result.doc,
                    grantedAt: keepGrantedAt ? fresh.grantedAt : fs.serverTimestamp(),
                    updatedAt: fs.serverTimestamp()
                });
            },
            { error: 'No se pudo guardar la membresía.' }
        );
        if (!ok) return;
        const summary = `${result.doc.tier} · ${periodLabel(Number(values().amount), values().unit)} · hasta ${fdateMs(result.until)}`;
        toast(`Membresía ${result.extended ? 'extendida' : 'dada'}: ${summary}.`, 'ok');
        logAction(result.extended ? 'membershipExtend' : 'membershipGrant', userTarget(user), [summary, result.doc.note].filter(Boolean).join(' · '));
        closeModal();
        afterMembershipChange(user, { ...result.doc });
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
    const ref = fs.doc(fs.db, 'memberships', user.id);
    let revoked = null;
    const ok = await withBusy(
        button,
        '...',
        async () => {
            const snap = await fs.getDoc(ref);
            const fresh = snap.exists() ? snap.data() : null;
            const result = buildRevoke({ existing: fresh, adminUid: state.currentUser.uid });
            if (result.error) throw new Error(result.error);
            await fs.updateDoc(ref, { ...result.doc, updatedAt: fs.serverTimestamp() });
            revoked = { ...fresh, ...result.doc };
        },
        { success: 'Membresía quitada.', error: 'No se pudo quitar la membresía.' }
    );
    if (!ok) return;
    logAction('membershipRevoke', userTarget(user), revoked.tier || '');
    afterMembershipChange(user, revoked);
}
