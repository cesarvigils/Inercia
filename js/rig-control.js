/*
 * CONTROL DE LOS PCS, arriba en RIGS (solo admin): encender y apagar los
 * simuladores, mandar pilotos a un servidor y elegir el reto del mes.
 *
 * El panel no llega a la red del local: deja una orden en acRigs/request y el
 * programa de la PC de control (repo Inercia-Rigs) la cumple y publica
 * acRigs/status. La lógica está en rig-control-logic.js.
 */

import '../css/rig-control.css';
import { plural, todayIn } from './format.js';
import { esc } from './html-safety.js';
import { $, $$, auth, closeModal, fs, hooks, logAction, modal } from './panel.js';
import {
    ASSISTS, MAX_NAME, PRESETS, bestLaps, buildSession, countRigs, dealCar, formatLap, isOnline, monthName, openServers, presetOf, rigState, troubles
} from './rig-control-logic.js';
import { carName, carsOf, trackName, tracksOf } from './servers-logic.js';
import { confirmDialog, toast, toastError, withBusy } from './ui.js';

const view = $('#rigControl');
const WAIT = { session: 170_000 }; // cerrar el juego, esperar plazas y abrir Steam lleva su rato
const SHUTDOWN_MS = 20_000; // lo mismo que espera la PC antes de apagarse

let close, status, lan, challenge, pending, timer;
let laps = [];
let last = {}; // lo último que se mandó en cada simulador, para no escribirlo de nuevo

const online = () => isOnline(status?.at?.toMillis());
const month = () => todayIn().slice(0, 7);
const rigs = () => status?.rigs || [];
const button = (action, label, style = 'ghost', data = '') => `<button type="button" class="${style}" data-action="${action}" ${data}>${label}</button>`;
const options = (list, value) => list.map(([id, label]) => `<option value="${esc(id)}"${String(id) === String(value) ? ' selected' : ''}>${esc(label)}</option>`).join('');

/* ---------------- órdenes ---------------- */

function note(text = '', { error = false, list = [], cancel = null } = {}) {
    const box = $('#rcNote');
    if (!box) return;
    box.hidden = !text;
    box.classList.toggle('error', error);
    box.innerHTML = `<span>${esc(text)}</span>${list.length ? `<ul>${list.map((x) => `<li><b>${esc(x.name)}</b> ${esc(x.message)}</li>`).join('')}</ul>` : ''}${cancel ? button('cancelPower', 'CANCELAR APAGADO', 'mini') : ''}`;
    if (cancel) box.querySelector('button').onclick = () => send('power', { ids: cancel, action: 'cancel' });
}

function finish(result) {
    const { action, payload, fromModal } = pending;
    clearTimeout(timer);
    pending = null;
    const list = troubles(result, rigs());
    const off = action === 'closeShop' || (action === 'power' && payload.action === 'shutdown');
    const cancel = off && !result.failed ? Object.keys(result.details || {}).filter((id) => result.details[id].ok) : [];
    note(result.message, { error: result.failed || list.some((x) => !x.ok), list, cancel: cancel.length ? cancel : null });
    if (cancel.length) {
        const mine = $('#rcNote button');
        setTimeout(() => mine?.isConnected && mine.remove(), SHUTDOWN_MS - 3000);
    }
    if (result.failed) toast(result.message, 'error', 7000);
    else {
        toast(result.message);
        if (fromModal) closeModal();
    }
    render();
}

async function send(action, payload = {}, { fromModal = false } = {}) {
    if (pending) return false;
    if (!online()) {
        toast('La PC de control no está conectada.', 'error');
        return false;
    }
    const mine = (pending = { id: crypto.randomUUID(), action, payload, fromModal });
    render();
    note('Esperando a la PC de control…');
    timer = setTimeout(() => {
        if (pending === mine) finish({ failed: true, message: 'La PC de control no confirmó. Fijate cómo quedaron los simuladores antes de repetirlo.' });
    }, WAIT[action] || 60_000);
    try {
        await fs.setDoc(fs.doc(fs.db, 'acRigs', 'request'), { action, payload, id: mine.id, uid: auth.currentUser.uid, at: fs.serverTimestamp(), issued: new Date() });
        return true;
    } catch (error) {
        console.error('[RIGS]', error);
        if (pending === mine) finish({ failed: true, message: 'No se pudo enviar. Puede haber otra orden esperando, o faltan las reglas de Firestore.' });
        return false;
    }
}

async function openShop() {
    if (await send('openShop')) logAction('rigsOpen', { type: 'rig' });
}

async function closeShop() {
    const { on, driving } = countRigs(rigs());
    const sure = await confirmDialog({
        title: '¿CERRAR EL LOCAL?',
        message: `Se apagan ${plural(on, 'simulador', 'simuladores')}.${driving ? ` OJO: hay ${plural(driving, 'piloto', 'pilotos')} en pista.` : ''} La PC de control sigue encendida.`,
        confirmLabel: 'APAGAR TODOS', danger: true
    });
    if (!sure) return;
    if (await send('closeShop')) logAction('rigsClose', { type: 'rig' });
}

async function rigAction(rig, action) {
    const ids = [rig.id];
    if (action === 'wake') return send('wake', { ids });
    if (rig.driving) {
        const what = { closeGame: 'Se cierra el juego', restart: 'Se reinicia el PC', shutdown: 'Se apaga el PC' }[action];
        if (!(await confirmDialog({ title: `¿${rig.name}?`, message: `${what} y ${rig.driver?.name || 'el piloto'} sale de la pista.`, confirmLabel: 'SÍ', danger: true }))) return;
    }
    return action === 'closeGame' ? send('closeGame', { ids }) : send('power', { ids, action });
}

/* ---------------- la lista ---------------- */

function rigHtml(rig) {
    const [style, label] = rigState(rig);
    const data = `data-rig="${esc(rig.id)}"`;
    const who = rig.driving && rig.driver ? `${esc(rig.driver.name)} · ${esc(carName(lan?.library, rig.driver.car))}` : '';
    const trouble = rig.error || (rig.online && !rig.steam ? 'Steam está cerrado' : !rig.online && !rig.wake ? 'Encendelo a mano la primera vez' : '');
    const actions = rig.online
        ? `${rig.driving ? button('closeGame', 'CERRAR JUEGO', 'mini', data) : ''}${button('restart', 'REINICIAR', 'mini', data)}${button('shutdown', 'APAGAR', 'mini', data)}`
        : button('wake', 'ENCENDER', 'mini', `${data}${rig.wake ? '' : ' data-blocked'}`);
    return `<li class="${style}"><strong>${esc(rig.name)}</strong><span class="rc-state">${label}</span><span class="rc-who">${who || esc(trouble)}</span><span class="rc-actions">${actions}</span></li>`;
}

let painted = '';

function render() {
    if (!close) return;
    const on = online();
    const { total, on: lit, driving } = countRigs(rigs());
    const at = status?.at?.toMillis();
    const html = `<header><h3>CONTROL DE LOS PCS</h3>
            <p class="rc-pc ${on ? 'on' : ''}">${on ? `PC DE CONTROL CONECTADA · ${lit} DE ${total} ENCENDIDOS · ${driving} EN PISTA` : `PC DE CONTROL SIN CONEXIÓN${at ? ` DESDE ${new Date(at).toLocaleString('es-HN', { dateStyle: 'short', timeStyle: 'short' })}` : ''}`}</p></header>
        <div class="rc-main">${button('session', 'INICIAR SESIÓN', 'primary')}${button('openShop', 'ABRIR LOCAL')}${button('closeShop', 'CERRAR LOCAL', 'ghost', lit ? '' : 'data-blocked')}${button('discover', 'BUSCAR PCS')}</div>
        ${on ? '' : '<p class="rc-help">Encendé la PC de control e iniciá sesión en Windows: el programa arranca solo. Si nunca se instaló, usá Inercia-Setup.exe.</p>'}
        ${on ? `<ul class="rc-list">${rigs().map(rigHtml).join('') || '<li><span class="rc-who">Todavía no hay simuladores. Instalá Inercia-Setup.exe en cada uno: aparecen solos.</span></li>'}</ul>` : ''}`;
    if (html !== painted) $('#rcPanel').innerHTML = painted = html;
    $$('#rigControl button[data-action], [data-rc-modal] button[type="submit"]').forEach((b) => {
        if (!['challenge', 'deleteLap'].includes(b.dataset.action)) b.disabled = Boolean(pending) || !on || b.hasAttribute('data-blocked');
    });
}

/* ---------------- INICIAR SESIÓN ---------------- */

function driverHtml(rig, index, server) {
    const before = last[rig.id] || {};
    const assists = before.assists || PRESETS.principiante.assists;
    const car = server?.cars.includes(before.car) ? before.car : dealCar(server, index);
    return `<fieldset class="rc-driver" data-rig="${esc(rig.id)}">
        <label class="rc-pick"><input type="checkbox" name="on"><span>${esc(rig.name)}${rig.driving ? '<small>EN PISTA</small>' : ''}</span></label>
        <label>PILOTO<input name="name" maxlength="${MAX_NAME}" autocomplete="off" placeholder="Nombre en pantalla"></label>
        <label>AUTO<select name="car">${options((server?.cars || []).map((id) => [id, carName(lan.library, id)]), car)}</select></label>
        <label>AYUDAS<select name="preset">${options([...Object.entries(PRESETS).map(([id, p]) => [id, p.label]), ['propio', 'A SU GUSTO']], presetOf(assists))}</select></label>
        <details><summary>Ver ayudas</summary><div>${ASSISTS.map(([key, label, values]) => `<label>${label}<select data-assist="${key}">${options(values, assists[key])}</select></label>`).join('')}</div></details>
    </fieldset>`;
}

function sessionModal() {
    const servers = openServers(lan);
    const ready = rigs().filter((r) => r.online);
    if (!servers.length || !ready.length) {
        modal(`<div data-rc-modal><span class="eyebrow">ASSETTO CORSA</span><h2>INICIAR SESIÓN</h2><p class="settings-description">${servers.length ? 'No hay simuladores encendidos. Usá ABRIR LOCAL y esperá a que arranquen.' : 'No hay ningún servidor corriendo. Iniciá uno y volvé acá.'}</p>${servers.length ? '' : '<button id="rcServers" class="primary" type="button">IR A SERVIDORES</button>'}</div>`);
        const go = $('#rcServers');
        if (go) go.onclick = () => { closeModal(); hooks.showView('servidores'); };
        return;
    }
    modal(`<form id="rcForm" data-rc-modal novalidate><span class="eyebrow">ASSETTO CORSA</span><h2>INICIAR SESIÓN</h2>
        <label>SERVIDOR<select name="server">${options(servers.map((s) => [s.id, `${s.name} · ${trackName(lan.library, s.track)} · ${s.clients} plazas`]))}</select></label>
        <div id="rcDrivers">${ready.map((rig, i) => driverHtml(rig, i, servers[0])).join('')}</div>
        <p id="rcError" class="error" role="alert" hidden></p>
        <button class="primary" type="submit">MANDAR A PISTA</button></form>`);
    const form = $('#rcForm');
    const serverNow = () => servers.find((s) => s.id === form.server.value);
    const fail = (text = '') => { $('#rcError').textContent = text; $('#rcError').hidden = !text; };

    form.onchange = ({ target }) => {
        const box = target.closest('fieldset');
        if (target.name === 'server') {
            $$('#rcDrivers select[name="car"]').forEach((select, i) => {
                const server = serverNow();
                select.innerHTML = options(server.cars.map((id) => [id, carName(lan.library, id)]), server.cars.includes(select.value) ? select.value : dealCar(server, i));
            });
        }
        if (target.name === 'preset' && PRESETS[target.value]) {
            box.querySelectorAll('[data-assist]').forEach((s) => (s.value = PRESETS[target.value].assists[s.dataset.assist]));
        }
        if (target.name === 'preset' && target.value === 'propio') box.querySelector('details').open = true;
        if (target.dataset.assist) box.querySelector('[name="preset"]').value = presetOf(assistsOf(box));
        fail();
    };
    // Escribir el nombre ya marca el simulador.
    form.oninput = ({ target }) => {
        if (target.name === 'name') target.closest('fieldset').querySelector('[name="on"]').checked = Boolean(target.value.trim());
    };
    form.onsubmit = async (event) => {
        event.preventDefault();
        const drivers = $$('#rcDrivers fieldset').filter((box) => box.querySelector('[name="on"]').checked).map((box) => ({
            id: box.dataset.rig,
            rig: rigs().find((r) => r.id === box.dataset.rig)?.name || box.dataset.rig,
            name: box.querySelector('[name="name"]').value,
            car: box.querySelector('[name="car"]').value,
            assists: assistsOf(box)
        }));
        const { payload, error } = buildSession(serverNow(), drivers);
        if (error) return fail(error);
        const busy = payload.drivers.map((d) => rigs().find((r) => r.id === d.id)).filter((r) => r?.driving);
        if (busy.length && !(await confirmDialog({ title: '¿SACARLOS DE LA PISTA?', message: `${busy.map((r) => r.name).join(', ')} todavía ${busy.length === 1 ? 'está' : 'están'} en pista: se cierra el juego y entran con el piloto nuevo.`, confirmLabel: 'SÍ, CAMBIAR', danger: true }))) return;
        for (const d of payload.drivers) last[d.id] = { car: d.car, assists: d.assists };
        if (await send('session', payload, { fromModal: true })) logAction('rigsSession', { type: 'rig' }, payload.drivers.map((d) => d.name).join(', '));
    };
}

const assistsOf = (box) => Object.fromEntries([...box.querySelectorAll('[data-assist]')].map((s) => [s.dataset.assist, Number(s.value)]));

/* ---------------- TIEMPOS A RESULTADOS ---------------- */

function renderLaps() {
    if (!close) return;
    const list = bestLaps(laps, challenge);
    $('#rcLaps').innerHTML = `<header><h3>TIEMPOS A RESULTADOS</h3><p>${monthName(month())}</p></header>
        <p class="rc-help">${challenge ? `Reto: <b>${esc(challenge.trackName)}</b> en <b>${esc(challenge.carName)}</b>. La mejor vuelta sin cortes de cada piloto sale sola en inerciahn.com.` : 'Elegí la pista y el auto del reto de este mes. Desde ahí, la mejor vuelta sin cortes de cada piloto sale sola en inerciahn.com.'}</p>
        <div class="rc-main">${button('challenge', challenge ? 'CAMBIAR RETO' : 'ELEGIR RETO', challenge ? 'ghost' : 'primary')}</div>
        ${challenge ? `<ol class="rc-list rc-laps">${list.slice(0, 20).map((l, i) => `<li><b>${i + 1}</b><strong>${esc(l.name)}</strong><span class="rc-time">${formatLap(l.ms)}</span>${button('deleteLap', 'BORRAR', 'mini', `data-lap="${esc(l.id)}" aria-label="Borrar el tiempo de ${esc(l.name)}"`)}</li>`).join('') || '<li><span class="rc-who">Todavía no hay vueltas.</span></li>'}</ol>` : ''}`;
}

function challengeModal() {
    const tracks = tracksOf(lan?.library);
    const cars = carsOf(lan?.library);
    if (!tracks.length || !cars.length) return toast('Falta la lista de autos y pistas: conectá la PC del servidor en SERVIDORES.', 'error', 6000);
    modal(`<form id="rcChallenge"><span class="eyebrow">${monthName(month())}</span><h2>RETO DEL MES</h2>
        <label>PISTA<select name="track">${options(tracks.map((t) => [t.id, t.label]), challenge?.track)}</select></label>
        <label>AUTO<select name="car">${options(cars.map((c) => [c.id, c.label]), challenge?.car)}</select></label>
        <p class="settings-description">Solo cuentan las vueltas de esa pista con ese auto. Si el Sheets también tiene tiempos de este mes, se juntan y queda el mejor de cada piloto.</p>
        <button class="primary" type="submit">GUARDAR</button></form>`);
    const form = $('#rcChallenge');
    form.onsubmit = (event) => {
        event.preventDefault();
        const track = form.track.value;
        const car = form.car.value;
        const chosen = { track, car, trackName: trackName(lan.library, track), carName: carName(lan.library, car) };
        withBusy(form.querySelector('button'), 'GUARDANDO...', async () => {
            await fs.setDoc(fs.doc(fs.db, 'lapChallenges', month()), { ...chosen, by: auth.currentUser.uid, at: fs.serverTimestamp() });
            closeModal();
            logAction('lapChallenge', { type: 'rig' }, `${chosen.trackName}, ${chosen.carName}`);
        }, { success: 'Reto guardado.', error: 'No se pudo guardar el reto.' });
    };
}

async function deleteLap(id) {
    const lap = laps.find((l) => l.id === id);
    if (!lap || !(await confirmDialog({ title: '¿BORRAR ESTE TIEMPO?', message: `${lap.name}, ${formatLap(lap.ms)}. También sale de Resultados.`, confirmLabel: 'BORRAR', danger: true }))) return;
    try {
        await fs.deleteDoc(fs.doc(fs.db, 'lapTimes', id));
        logAction('lapDelete', { type: 'rig' }, `${lap.name}, ${formatLap(lap.ms)}`);
    } catch (error) {
        toastError(error, 'No se pudo borrar.');
    }
}

/* ---------------- abrir y cerrar ---------------- */

view.addEventListener('click', ({ target }) => {
    const b = target.closest('button[data-action]');
    if (!b || b.disabled) return;
    const { action, rig, lap } = b.dataset;
    if (action === 'session') sessionModal();
    else if (action === 'openShop') openShop();
    else if (action === 'closeShop') closeShop();
    else if (action === 'discover') send('discover');
    else if (action === 'challenge') challengeModal();
    else if (action === 'deleteLap') deleteLap(lap);
    else if (rig) rigAction(rigs().find((r) => r.id === rig), action);
});

export function manageRigControl(open) {
    if (open && close) return;
    close?.();
    view.hidden = !open;
    if (!open) return;
    painted = '';
    view.innerHTML = '<div class="card rc"><p id="rcNote" class="sv-note" role="status" hidden></p><div id="rcPanel"></div></div><div class="card rc" id="rcLaps"></div>';
    const { db, doc, collection, onSnapshot, query, where } = fs;
    const failed = () => note('No se pudo leer el estado. Faltan publicar las reglas de Firestore (acRigs, lapTimes, lapChallenges).', { error: true });
    const stops = [
        onSnapshot(doc(db, 'acRigs', 'status'), (snap) => {
            status = snap.data();
            const result = pending && status?.results?.find((r) => r.id === pending.id);
            if (result) finish(result);
            else render();
        }, failed),
        onSnapshot(doc(db, 'acLan', 'status'), (snap) => { lan = snap.data(); render(); }, failed),
        onSnapshot(doc(db, 'lapChallenges', month()), (snap) => { challenge = snap.data(); renderLaps(); }, failed),
        onSnapshot(query(collection(db, 'lapTimes'), where('month', '==', month())), (snap) => { laps = snap.docs.map((d) => ({ id: d.id, ...d.data() })); renderLaps(); }, failed)
    ];
    const tick = setInterval(render, 5000);
    close = () => {
        stops.forEach((stop) => stop());
        clearInterval(tick);
        clearTimeout(timer);
        if ($('[data-rc-modal], #rcChallenge')) closeModal();
        status = lan = challenge = pending = close = null;
        laps = [];
        view.replaceChildren();
    };
    render();
    renderLaps();
}
