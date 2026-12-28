/*
 * ACCESOS (solo admin): quién está en el local, las tarjetas RFID de cada
 * persona y el registro de entradas, salidas y visitas. Las reglas están en
 * js/access-logic.js. Escucha la base de datos solo con la vista abierta.
 */
import { ALERTS, SOURCES, cardCode, fromLocalInput, initials, isIncomplete, last4, ms, shiftProblem, shopDay, timeline, toLocalInput } from './access-logic.js';
import { addDays } from './calendar-logic.js';
import { TIME_ZONE, ftime, plural } from './format.js';
import { esc } from './html-safety.js';
import { $, $$, closeModal, fs, localMidnight, logAction, modal, state, today } from './panel.js';
import { confirmDialog, toast, withBusy } from './ui.js';
import { loadUserDirectory, searchUsers } from './user-directory.js';

const DAYS = 31;
const KINDS = { staff: 'EQUIPO', client: 'CLIENTE' };
const MOVES = { in: 'ENTRADA', out: 'SALIDA', visit: 'VISITA' };
const empty = () => ({ people: [], cards: [], shifts: [], openShifts: [], visits: [], alerts: [], staff: [] });

let data = empty();
let loaded = new Set();
let failed = '';
let stops = [];
let tab = 'ahora';

const byId = (id) => data.people.find((p) => p.id === id);
const allShifts = () => [...new Map([...data.shifts, ...data.openShifts].map((s) => [s.id, s])).values()];
const when = (at, options = { dateStyle: 'short', timeStyle: 'short' }) => new Date(ms(at)).toLocaleString('es-HN', { timeZone: TIME_ZONE, ...options });
const hour = (at) => when(at, { hour: 'numeric', minute: '2-digit', hour12: true });
const target = (p) => ({ type: 'access', id: p.id, label: p.name });
const face = (p) => (p?.photo ? `<img class="face" src="${esc(p.photo)}" alt="">` : `<span class="face">${esc(initials(p?.name))}</span>`);
const at = (value) => fs.Timestamp.fromMillis(value);
const by = () => ({ by: state.currentUser.uid, byEmail: state.currentUser.email || null });

/* ---------- datos ---------- */

export function manageAccess(active) {
    if (!active) {
        stops.forEach((stop) => stop());
        stops = [];
        data = empty();
        loaded = new Set();
        failed = '';
        return;
    }
    if (stops.length) return;
    const col = (name) => fs.collection(fs.db, name);
    const since = localMidnight(addDays(today(), -DAYS));
    const on = (key, ref) => stops.push(fs.onSnapshot(
        ref,
        (s) => {
            data[key] = s.docs.map((d) => ({ id: d.id, ...d.data() }));
            loaded.add(key);
            render();
        },
        (error) => {
            console.error('[ACCESOS]', error);
            failed = error?.code || 'error';
            render();
        }
    ));
    on('people', col('accessPeople'));
    on('cards', col('accessCards'));
    on('staff', col('adminUsers'));
    on('shifts', fs.query(col('accessShifts'), fs.where('inAt', '>=', since)));
    // Los abiertos, aunque sean de hace más de un mes.
    on('openShifts', fs.query(col('accessShifts'), fs.where('outAt', '==', null)));
    on('visits', fs.query(col('accessVisits'), fs.where('at', '>=', since)));
    on('alerts', fs.query(col('accessAlerts'), fs.where('seen', '==', false)));
    render();
}

/* ---------- pantalla ---------- */

function render() {
    const notice = $('#accessNotice');
    notice.hidden = !failed && loaded.size === 7;
    notice.textContent = failed ? (failed === 'permission-denied' ? 'Falta publicar las reglas de la base de datos para usar ACCESOS.' : 'No se pudo cargar ACCESOS. Recargá la página.') : 'Cargando…';
    $('#accessBody').hidden = !notice.hidden;
    if (!notice.hidden) return;
    renderNow();
    renderPeople();
    renderHistory();
}

function renderNow() {
    const now = Date.now();
    const open = allShifts().filter((s) => s.outAt == null);
    const pending = open.filter((s) => isIncomplete(s, now)).sort((a, b) => ms(b.inAt) - ms(a.inAt));
    const alerts = [...data.alerts].sort((a, b) => ms(b.at) - ms(a.at));
    const count = pending.length + alerts.length;
    $('#accessTodo').hidden = !count;
    $('#accessTodo').innerHTML = `<h3>${plural(count, 'COSA POR REVISAR', 'COSAS POR REVISAR')}</h3>${pending
        .map((s) => `<div class="access-row"><div><strong>${esc(s.name)} no marcó la salida</strong><small>Entró el ${esc(when(s.inAt))}</small></div><button type="button" class="mini" data-fix="${esc(s.id)}">CORREGIR</button></div>`)
        .join('')}${alerts
        .map((x) => `<div class="access-row"><div><strong>${x.name ? `${esc(x.name)}: ` : ''}${esc(ALERTS[x.type] || x.type)}</strong><small>${esc(when(x.at))}, tarjeta terminada en ${esc(x.last4)}</small></div><button type="button" class="mini ghost" data-seen="${esc(x.id)}">VISTO</button></div>`)
        .join('')}`;

    const inside = open.filter((s) => !isIncomplete(s, now)).sort((a, b) => ms(a.inAt) - ms(b.inAt));
    $('#accessInside').innerHTML = `<h3>EQUIPO EN EL LOCAL <b>${inside.length}</b></h3>${
        inside.map((s) => `<div class="access-row">${face(byId(s.uid) || s)}<div><strong>${esc(s.name)}</strong><small>Desde las ${esc(hour(s.inAt))}</small></div><button type="button" class="mini ghost" data-leave="${esc(s.id)}">DAR SALIDA</button></div>`).join('')
        || '<p class="access-none">No hay nadie del equipo adentro.</p>'}`;

    const visits = data.visits.filter((v) => shopDay(v.at) === shopDay(now)).sort((a, b) => ms(b.at) - ms(a.at));
    $('#accessVisits').innerHTML = `<h3>CLIENTES DE HOY <b>${visits.length}</b></h3>${
        visits.map((v) => {
            const r = v.reservationId && state.reservations.find((x) => x.id === v.reservationId);
            return `<div class="access-row">${face(byId(v.uid) || v)}<div><strong>${esc(v.name)}</strong><small>${r ? `Reserva ${esc(r.code || '')} a las ${esc(ftime(r.time))}` : 'Sin reserva hoy'}</small></div><time>${esc(hour(v.at))}</time></div>`;
        }).join('') || '<p class="access-none">Todavía no pasó ningún cliente con tarjeta.</p>'}`;
}

const cardLabel = (p) => (p.cardCode ? `TERMINA EN ${last4(p.cardCode)}` : data.cards.some((c) => c.uid === p.id && c.status === 'blocked') ? 'BLOQUEADA' : 'SIN TARJETA');

function renderPeople() {
    const needle = $('#accessSearch').value.trim().toLowerCase();
    const seen = new Map();
    for (const x of [...allShifts().flatMap((s) => [[s.uid, ms(s.inAt)], [s.uid, ms(s.outAt)]]), ...data.visits.map((v) => [v.uid, ms(v.at)])]) {
        if (x[1] && x[1] > (seen.get(x[0]) || 0)) seen.set(x[0], x[1]);
    }
    const list = data.people
        .filter((p) => !needle || p.name.toLowerCase().includes(needle))
        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'staff' ? -1 : 1));
    $('#accessPeople').innerHTML = list
        .map((p) => `<tr><td><span class="access-who">${face(p)}${esc(p.name)}</span></td><td>${KINDS[p.kind]}</td><td class="${p.cardCode ? '' : 'access-off'}">${cardLabel(p)}</td><td>${seen.has(p.id) ? esc(when(seen.get(p.id))) : '—'}</td><td class="row-actions"><button type="button" class="mini" data-person="${esc(p.id)}">ABRIR</button></td></tr>`)
        .join('') || `<tr><td colspan="5">${needle ? 'No hay nadie con ese nombre.' : 'Todavía no hay tarjetas. Tocá NUEVA TARJETA para empezar.'}</td></tr>`;
}

function renderHistory() {
    const text = $('#accessHistorySearch').value;
    const rows = timeline(allShifts(), data.visits, { text }).slice(0, 300);
    $('#accessHistory').innerHTML = rows
        .map((x) => `<tr><td>${esc(when(x.at))}</td><td>${esc(x.name)}</td><td>${MOVES[x.type]}</td><td><span>${SOURCES[x.source] || ''}${x.source === 'manual' && x.corrections?.length ? `<br><small>Corregido por ${esc(x.corrections.at(-1).byEmail || '')}: ${esc(x.corrections.at(-1).reason)}</small>` : x.note ? `<br><small>${esc(x.by || '')}: ${esc(x.note)}</small>` : ''}</span></td><td class="row-actions">${x.shiftId ? `<button type="button" class="mini ghost" data-fix="${esc(x.shiftId)}">CORREGIR</button>` : ''}</td></tr>`)
        .join('') || `<tr><td colspan="5">${text ? 'No hay registros con ese nombre.' : 'Todavía no hay registros.'}</td></tr>`;
}

function showTab(next) {
    tab = next;
    $$('[data-access-tab]').forEach((b) => {
        b.classList.toggle('active', b.dataset.accessTab === tab);
        b.setAttribute('aria-pressed', b.dataset.accessTab === tab);
    });
    $$('[data-access-panel]').forEach((x) => (x.hidden = x.dataset.accessPanel !== tab));
}

/* ---------- campo de tarjeta ---------- */

const cardField = (required) => `<label>TARJETA<input name="card" inputmode="numeric" autocomplete="off" maxlength="10" placeholder="Pasá la tarjeta por el lector" ${required ? 'required' : ''}></label>`;

/* El lector termina con Enter: eso no tiene que enviar el formulario. */
function watchCard(form) {
    form.elements.card.onkeydown = (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (cardCode(event.target.value)) form.querySelector('.primary').focus();
    };
    // Una segunda pasada reemplaza a la primera.
    form.elements.card.onfocus = (event) => event.target.select();
}

const fail = (message) => { throw Object.assign(new Error(message), { userFacing: true }); };

/* Le pone la tarjeta a la persona y bloquea la que tenía, todo junto. */
function linkCard(uid, code, person) {
    return fs.runTransaction(fs.db, async (tx) => {
        const cardRef = fs.doc(fs.db, 'accessCards', code);
        const personRef = fs.doc(fs.db, 'accessPeople', uid);
        const card = await tx.get(cardRef);
        const saved = await tx.get(personRef);
        const owner = card.exists() ? card.data() : null;
        if (owner?.status === 'active') fail(owner.uid === uid ? 'Esa ya es su tarjeta.' : `Esa tarjeta es de ${byId(owner.uid)?.name || 'otra persona'}.`);
        if (owner && owner.uid !== uid) fail(`Esa tarjeta está bloqueada (era de ${byId(owner.uid)?.name || 'otra persona'}).`);
        if (person && saved.exists()) fail(`${saved.data().name} ya está en la lista. Abrí su ficha.`);
        const old = saved.exists() ? saved.data().cardCode : null;
        if (old) tx.update(fs.doc(fs.db, 'accessCards', old), { status: 'blocked', blockedAt: fs.serverTimestamp() });
        tx.set(cardRef, { uid, status: 'active', linkedAt: fs.serverTimestamp(), linkedBy: state.currentUser.uid });
        if (person) tx.set(personRef, { ...person, cardCode: code, pinSet: false, createdAt: fs.serverTimestamp() });
        else tx.update(personRef, { cardCode: code });
    });
}

/* ---------- foto ---------- */

/* Recorta al centro y achica a 320x320. */
async function photoFrom(file) {
    const image = await createImageBitmap(file).catch(() => fail('Ese archivo no es una foto que se pueda abrir. Usá JPG o PNG.'));
    const side = Math.min(image.width, image.height);
    const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 320 });
    canvas.getContext('2d').drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 320, 320);
    return canvas.toDataURL('image/jpeg', 0.82);
}
const photoField = '<label>FOTO (OPCIONAL)<input name="photo" type="file" accept="image/*"></label>';
const pickedPhoto = (form) => { const file = form.elements.photo.files[0]; return file ? photoFrom(file) : null; };

/* ---------- nueva tarjeta ---------- */

function openNew() {
    let kind = 'staff';
    let client = null;
    const free = data.staff.filter((s) => s.enabled === true && !byId(s.id));
    modal(`
        <span class="eyebrow">ACCESOS</span>
        <h2>NUEVA TARJETA</h2>
        <form id="accessNewForm">
            <div class="segmented access-kind" role="group" aria-label="Para quién"><button type="button" class="filter" data-kind="staff">EQUIPO</button><button type="button" class="filter" data-kind="client">CLIENTE</button></div>
            <div data-for="staff">
                <label>CUENTA DEL PANEL<select name="account">${free.map((s) => `<option value="${esc(s.id)}">${esc(s.email || s.id)}${s.role === 'worker' ? '' : ' (admin)'}</option>`).join('') || '<option value="">TODAS YA TIENEN TARJETA</option>'}</select></label>
                <label>NOMBRE Y APELLIDO<input name="name" maxlength="80" autocomplete="off"></label>
            </div>
            <div data-for="client">
                <label>CLIENTE<input name="search" type="search" autocomplete="off" placeholder="Nombre, correo o teléfono"></label>
                <div id="accessClients" class="access-pick"></div>
            </div>
            ${photoField}
            ${cardField(true)}
            <button class="primary" type="submit">VINCULAR TARJETA</button>
        </form>`);
    const form = $('#accessNewForm');
    const f = form.elements;
    watchCard(form);
    const drawClients = () => {
        $('#accessClients').innerHTML = client
            ? `<button type="button" class="chosen" data-clear>${esc(client.name)}<small>${esc(client.email)}. Tocá para cambiar</small></button>`
            : f.search.value.trim().length < 2 ? '' : searchUsers(f.search.value).filter((u) => !byId(u.id)).slice(0, 5)
                .map((u) => `<button type="button" data-client="${esc(u.id)}">${esc(u.name)}<small>${esc(u.email)}</small></button>`).join('') || '<p>No hay clientes con ese dato que no tengan ya una tarjeta.</p>';
    };
    const choose = (next) => {
        kind = next;
        $$('#accessNewForm [data-kind]').forEach((b) => { b.classList.toggle('active', b.dataset.kind === kind); b.setAttribute('aria-pressed', b.dataset.kind === kind); });
        $$('#accessNewForm [data-for]').forEach((x) => (x.hidden = x.dataset.for !== kind));
        if (kind === 'client') loadUserDirectory(fs).then(drawClients).catch(() => toast('No se pudo cargar la lista de clientes.', 'error'));
    };
    choose('staff');
    f.search.oninput = drawClients;
    form.onclick = (event) => {
        const el = (s) => event.target.closest(s);
        if (el('[data-kind]')) choose(el('[data-kind]').dataset.kind);
        else if (el('[data-clear]')) { client = null; drawClients(); f.search.focus(); }
        else if (el('[data-client]')) { client = searchUsers(f.search.value).find((u) => u.id === el('[data-client]').dataset.client); drawClients(); f.card.focus(); }
    };
    form.onsubmit = async (event) => {
        event.preventDefault();
        const uid = kind === 'staff' ? f.account.value : client?.id;
        const name = kind === 'staff' ? f.name.value.trim() : client?.name;
        const code = cardCode(f.card.value);
        if (!uid) return toast(kind === 'staff' ? 'No quedan cuentas del panel sin tarjeta.' : 'Buscá y elegí al cliente.', 'error');
        if (!name) return toast('Falta el nombre.', 'error');
        if (!code) return toast('La tarjeta tiene 10 números. Pasala otra vez.', 'error');
        const ok = await withBusy(form.querySelector('.primary'), 'VINCULANDO...', async () => linkCard(uid, code, { kind, name, photo: (await pickedPhoto(form)) || '' }), {
            success: `${name} ya puede usar su tarjeta.`, error: 'No se pudo vincular.'
        });
        if (!ok) return;
        logAction('accessLink', { type: 'access', id: uid, label: name }, `termina en ${last4(code)}`);
        closeModal();
    };
}

/* ---------- ficha ---------- */

function openPerson(id) {
    const p = byId(id);
    if (!p) return;
    modal(`
        <span class="eyebrow">${KINDS[p.kind]}</span>
        <h2>${esc(p.name)}</h2>
        <div class="access-card">${face(p)}<div><strong>${cardLabel(p)}</strong><small>${p.kind === 'staff' ? (p.pinSet ? 'Ya creó su PIN' : 'Crea su PIN la próxima vez que pase la tarjeta') : 'Los clientes no usan PIN'}</small></div></div>
        <form id="accessPersonForm">
            ${photoField}
            <label>${p.cardCode ? 'CAMBIAR TARJETA (BLOQUEA LA ANTERIOR)' : 'TARJETA NUEVA'}<input name="card" inputmode="numeric" autocomplete="off" maxlength="10" placeholder="Pasá la tarjeta por el lector"></label>
            <button class="primary" type="submit">GUARDAR</button>
        </form>
        <div class="actions access-actions">
            ${p.cardCode ? '<button type="button" class="danger" id="accessBlock">BLOQUEAR TARJETA</button>' : ''}
            ${p.kind === 'staff' && p.pinSet ? '<button type="button" class="ghost" id="accessPin">BORRAR PIN</button>' : ''}
            ${p.photo ? '<button type="button" class="ghost" id="accessPhoto">QUITAR FOTO</button>' : ''}
        </div>`);
    const form = $('#accessPersonForm');
    const ref = fs.doc(fs.db, 'accessPeople', id);
    watchCard(form);
    form.onsubmit = async (event) => {
        event.preventDefault();
        const typed = form.elements.card.value.trim();
        const code = cardCode(typed);
        if (typed && !code) return toast('La tarjeta tiene 10 números. Pasala otra vez.', 'error');
        if (!typed && !form.elements.photo.files.length) return toast('No cambiaste nada.', 'info');
        const ok = await withBusy(form.querySelector('.primary'), 'GUARDANDO...', async () => {
            const photo = await pickedPhoto(form);
            if (code) await linkCard(id, code);
            if (photo) await fs.updateDoc(ref, { photo });
        }, { success: 'Cambios guardados.', error: 'No se pudo guardar.' });
        if (!ok) return;
        logAction(code ? 'accessLink' : 'accessUpdate', target(p), code ? `termina en ${last4(code)}` : 'foto');
        closeModal();
    };
    const act = (selector, ask, work, action, success) => {
        const button = $(selector);
        if (button) button.onclick = async () => {
            if (ask && !(await confirmDialog(ask))) return;
            if (!(await withBusy(button, '...', work, { success, error: 'No se pudo guardar.' }))) return;
            logAction(action, target(p));
            closeModal();
        };
    };
    act('#accessBlock', { title: '¿BLOQUEAR LA TARJETA?', message: `La tarjeta de ${p.name} deja de funcionar ya mismo. Su historial queda. Después le podés dar otra.`, confirmLabel: 'BLOQUEAR', danger: true }, () => {
        const batch = fs.writeBatch(fs.db);
        batch.update(fs.doc(fs.db, 'accessCards', p.cardCode), { status: 'blocked', blockedAt: fs.serverTimestamp() });
        batch.update(ref, { cardCode: null });
        return batch.commit();
    }, 'accessBlock', 'Tarjeta bloqueada.');
    act('#accessPin', { title: '¿BORRAR EL PIN?', message: `${p.name} crea uno nuevo la próxima vez que pase la tarjeta.`, confirmLabel: 'BORRAR PIN' }, () => {
        const batch = fs.writeBatch(fs.db);
        batch.delete(fs.doc(fs.db, 'accessPins', id));
        batch.update(ref, { pinSet: false });
        return batch.commit();
    }, 'accessPin', 'PIN borrado.');
    act('#accessPhoto', null, () => fs.updateDoc(ref, { photo: '' }), 'accessUpdate', 'Foto quitada.');
}

/* ---------- a mano y correcciones ---------- */

/* El campo no tiene segundos: el minuto actual es "ahora", no su comienzo. */
const typedTime = (value) => (value === toLocalInput(Date.now()) ? Date.now() : fromLocalInput(value));

const timeInput = (name, label, value, required = true) => `<label>${label}<input name="${name}" type="datetime-local" value="${value == null ? '' : toLocalInput(value)}" ${required ? 'required' : ''}></label>`;
const reasonField = '<label>MOTIVO<input name="reason" maxlength="120" required autocomplete="off" placeholder="Olvidó la tarjeta"></label>';

function openManual() {
    if (!data.people.length) return toast('Primero agregá a alguien con NUEVA TARJETA.', 'info');
    const people = [...data.people].sort((a, b) => a.name.localeCompare(b.name));
    modal(`
        <span class="eyebrow">ACCESOS</span>
        <h2>REGISTRAR A MANO</h2>
        <form id="accessManualForm">
            <label>PERSONA<select name="uid">${people.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${KINDS[p.kind].toLowerCase()})</option>`).join('')}</select></label>
            <p id="accessManualWhat" class="access-what"></p>
            ${timeInput('at', 'HORA', Date.now())}
            ${reasonField}
            <button class="primary" type="submit">GUARDAR</button>
        </form>`);
    const form = $('#accessManualForm');
    const openOf = (uid) => allShifts().find((s) => s.uid === uid && s.outAt == null && !isIncomplete(s, Date.now()));
    const kindOf = () => { const p = byId(form.elements.uid.value); return p.kind === 'client' ? 'visit' : openOf(p.id) ? 'out' : 'in'; };
    const draw = () => { $('#accessManualWhat').innerHTML = { in: 'Se registra una <b>ENTRADA</b>.', out: 'Está adentro: se registra su <b>SALIDA</b>.', visit: 'Se registra una <b>VISITA</b>.' }[kindOf()]; };
    form.elements.uid.onchange = draw;
    draw();
    form.onsubmit = async (event) => {
        event.preventDefault();
        const p = byId(form.elements.uid.value);
        const what = kindOf();
        const time = typedTime(form.elements.at.value);
        const reason = form.elements.reason.value.trim();
        const now = Date.now();
        if (!reason) return toast('Falta el motivo.', 'error');
        const open = openOf(p.id);
        const problem = what === 'visit'
            ? time > now ? 'La hora no puede ser en el futuro.' : ''
            : shiftProblem({ inAt: what === 'out' ? ms(open.inAt) : time, outAt: what === 'out' ? time : null, now, others: allShifts().filter((s) => s.uid === p.id && s.id !== open?.id) });
        if (problem) return toast(problem, 'error');
        const note = { ...by(), reason, at: new Date(now).toISOString() };
        const ok = await withBusy(form.querySelector('.primary'), 'GUARDANDO...', () => {
            if (what === 'visit') return fs.addDoc(fs.collection(fs.db, 'accessVisits'), { uid: p.id, name: p.name, at: at(time), source: 'manual', reservationId: null, note: reason, ...by() });
            if (what === 'in') return fs.addDoc(fs.collection(fs.db, 'accessShifts'), { uid: p.id, name: p.name, inAt: at(time), outAt: null, inSource: 'manual', outSource: null, corrections: [note] });
            return fs.updateDoc(fs.doc(fs.db, 'accessShifts', open.id), { outAt: at(time), outSource: 'manual', corrections: [...(open.corrections || []), note] });
        }, { success: `${MOVES[what]} de ${p.name} registrada.`, error: 'No se pudo guardar.' });
        if (!ok) return;
        logAction('accessManual', target(p), `${MOVES[what].toLowerCase()} ${when(time)} · ${reason}`);
        closeModal();
    };
}

function openFix(id, { leaving = false } = {}) {
    const s = allShifts().find((x) => x.id === id);
    if (!s) return;
    const now = Date.now();
    modal(`
        <span class="eyebrow">TURNO</span>
        <h2>${esc(s.name)}</h2>
        <form id="accessFixForm">
            <div class="form-row">${timeInput('inAt', 'ENTRADA', s.inAt)}${timeInput('outAt', 'SALIDA', s.outAt ?? (leaving ? now : null), leaving || isIncomplete(s, now) || s.outAt != null)}</div>
            ${reasonField}
            <button class="primary" type="submit">GUARDAR</button>
        </form>
        ${s.corrections?.length ? `<h3>CORRECCIONES</h3><ul class="moves access-notes">${s.corrections.map((c) => `<li><span>${esc(c.reason)}<small>${esc(when(c.at))}, ${esc(c.byEmail || '')}</small></span></li>`).join('')}</ul>` : ''}`);
    const form = $('#accessFixForm');
    form.onsubmit = async (event) => {
        event.preventDefault();
        // El campo no tiene segundos: si no lo tocaron, queda la hora exacta.
        const read = (name, before) => (before != null && form.elements[name].value === toLocalInput(before) ? ms(before) : typedTime(form.elements[name].value));
        const inAt = read('inAt', s.inAt);
        const outAt = form.elements.outAt.value ? read('outAt', s.outAt) : null;
        const reason = form.elements.reason.value.trim();
        if (!reason) return toast('Falta el motivo.', 'error');
        const problem = shiftProblem({ inAt, outAt, now: Date.now(), others: allShifts().filter((x) => x.uid === s.uid && x.id !== s.id) });
        if (problem) return toast(problem, 'error');
        const changedIn = inAt !== ms(s.inAt);
        const changedOut = outAt !== ms(s.outAt);
        if (!changedIn && !changedOut) return toast('No cambiaste ninguna hora.', 'info');
        const ok = await withBusy(form.querySelector('.primary'), 'GUARDANDO...', () => fs.updateDoc(fs.doc(fs.db, 'accessShifts', id), {
            ...(changedIn && { inAt: at(inAt), inSource: 'manual' }),
            ...(changedOut && { outAt: outAt == null ? null : at(outAt), outSource: outAt == null ? null : 'manual' }),
            corrections: [...(s.corrections || []), { ...by(), reason, at: new Date().toISOString(), before: { inAt: ms(s.inAt), outAt: ms(s.outAt) } }]
        }), { success: 'Turno corregido.', error: 'No se pudo guardar.' });
        if (!ok) return;
        logAction('accessFix', { type: 'access', id: s.uid, label: s.name }, `${when(inAt)} a ${outAt == null ? 'sin salida' : when(outAt)} · ${reason}`);
        closeModal();
    };
}

export function setupAccess() {
    $('#newCardBtn').onclick = openNew;
    $('#accessManualBtn').onclick = openManual;
    $('#accessSearch').oninput = renderPeople;
    $('#accessHistorySearch').oninput = renderHistory;
    $$('[data-access-tab]').forEach((b) => (b.onclick = () => showTab(b.dataset.accessTab)));
    // Un turno abierto pasa a "no marcó la salida" al cambiar el día.
    setInterval(() => { if (stops.length && !document.hidden) render(); }, 60_000);
    $('#view-accesos').addEventListener('click', (event) => {
        const el = (key) => event.target.closest(`[data-${key}]`);
        if (el('fix')) openFix(el('fix').dataset.fix);
        else if (el('leave')) openFix(el('leave').dataset.leave, { leaving: true });
        else if (el('person')) openPerson(el('person').dataset.person);
        else if (el('seen')) {
            const button = el('seen');
            withBusy(button, '...', () => fs.updateDoc(fs.doc(fs.db, 'accessAlerts', button.dataset.seen), { seen: true, seenBy: state.currentUser.uid }), { error: 'No se pudo guardar.' });
        }
    });
}
