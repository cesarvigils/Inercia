/*
 * SERVIDORES: las carreras de Assetto Corsa en la red del local.
 *
 * El panel no habla con los simuladores: deja una orden en acLan/request y el
 * agente (agent/, en la PC del servidor) la ejecuta y publica acLan/status.
 * Una orden a la vez. La lógica está en servers-logic.js.
 */

import { getStorage, ref, uploadBytesResumable } from 'firebase/storage';
import { doc, onSnapshot, setDoc, serverTimestamp } from 'firebase/firestore';
import '../css/servers.css';
import { db, auth } from '../firebase-config.js';
import { plural } from './format.js';
import { esc } from './html-safety.js';
import { $, $$, closeModal, modal } from './panel.js';
import {
    MAX_RIGS, carName, carsOf, formProblem, freePorts, gridOf, hasNames, invitesOf, isOnline, seatsInUse, serverState, setupName, skinName, sortServers, startProblem, trackName, tracksOf
} from './servers-logic.js';
import { confirmDialog, toast } from './ui.js';

const demo = __AC_DEMO__;
const DEMO_KEY = 'ac.demo:2';
const view = $('#view-servidores');
const MB = 1024 * 1024;

let close, state, pending, timeout, upload;
let modalSend = false; // la orden salió de una ventana: se cierra si sale bien

const online = () => Boolean(state) && (demo || isOnline(state.at?.toMillis()));
const serverBy = (id) => state?.servers.find((s) => s.id === id);
const titleOf = (s) => s.title || s.name;
const options = (list, value, empty) =>
    `${empty ? `<option value="">${esc(empty)}</option>` : ''}${value && !list.some((x) => x.id === value) ? `<option value="${esc(value)}" selected>${esc(value)} (no instalado)</option>` : ''}${list
        .map((x) => `<option value="${esc(x.id)}"${x.id === value ? ' selected' : ''}>${esc(x.label)}</option>`)
        .join('')}`;
const button = (action, label, style = 'ghost', data = '') => `<button type="button" class="${style}" data-action="${action}" ${data}>${label}</button>`;

/* ---------------- demo ---------------- */

function sample() {
    try {
        const saved = JSON.parse(localStorage.getItem(DEMO_KEY));
        if (saved) return saved;
    } catch {
        // Se arma de nuevo.
    }
    const car = (...skins) => ({ skins, setups: [] });
    return {
        addresses: ['192.168.1.12'],
        library: {
            cars: {
                bmw_m3_e30: car('0_alpine_white', '1_brilliant_red', '2_diamond_black'),
                ks_mazda_mx5_cup: car('00_official', '01_blue'),
                ks_porsche_911_gt3_r_2016: car('00_white', '01_orange'),
                lotus_98t: car('0_black_gold')
            },
            tracks: ['monza', 'imola', 'spa', 'ks_nurburgring/layout_gp_a', 'ks_brands_hatch/indy'],
            packages: ['demo_gt.zip'],
            names: {
                cars: { bmw_m3_e30: 'BMW M3 E30', ks_mazda_mx5_cup: 'Mazda MX5 Cup', ks_porsche_911_gt3_r_2016: 'Porsche 911 GT3 R 2016', lotus_98t: 'Lotus 98T' },
                tracks: { monza: 'Monza', imola: 'Imola', spa: 'Spa', 'ks_nurburgring/layout_gp_a': 'Nürburgring - GP', 'ks_brands_hatch/indy': 'Brands Hatch - Indy' }
            }
        },
        servers: [
            { id: crypto.randomUUID(), name: 'Carrera de la noche', clients: 6, track: 'monza', port: 9600, http: 8081, practice: 15, qualify: 5, laps: 8, random: true, entries: [{ model: 'bmw_m3_e30', skin: '', setup: '' }, { model: 'ks_mazda_mx5_cup', skin: '', setup: '' }] },
            { id: 'cm-demo', cm: true, folder: 'SERVER_01', name: 'Copa GT3', clients: 4, track: 'ks_nurburgring/layout_gp_a', port: 9601, http: 8082, practice: 20, qualify: 10, laps: 0, entries: [{ model: 'ks_porsche_911_gt3_r_2016' }] }
        ],
        details: {},
        running: []
    };
}

const demoRace = (s) => ({
    http: true, udp: true, plugin: true, instance: 'demo',
    drivers: ['Valeria Modelo', 'Diego Inventado', 'Camila Ensayo'].slice(0, s.clients).map((name, slot) => ({ name, slot, token: `demo-${slot}`, model: s.entries[slot % s.entries.length].model }))
});

function simulate(action, p) {
    const { servers, library } = state;
    if (action === 'start') {
        state.running.push(p.id);
        state.details[p.id] = demoRace(serverBy(p.id));
    }
    if (action === 'stop') state.running = state.running.filter((id) => id !== p.id);
    if (action === 'delete') state.servers = servers.filter((s) => s.id !== p.id);
    if (action === 'save') state.servers = [...servers.filter((s) => s.id !== p.id), p];
    if (action === 'kick') state.details[p.id].drivers = state.details[p.id].drivers.filter((d) => d.token !== p.token);
    if (action === 'install' || action === 'upload') {
        library.cars.demo_gt = { skins: ['01', '02'], setups: [] };
        library.names.cars.demo_gt = 'Demo GT';
        library.packages = [];
    }
    if (action === 'setup') library.cars[p.model].setups.push(`${p.model}__${p.filename}`);
    localStorage.setItem(DEMO_KEY, JSON.stringify(state));
    return {};
}

/* ---------------- órdenes ---------------- */

const DONE = {
    start: 'Servidor iniciado.', stop: 'Servidor detenido.', save: 'Servidor guardado.', delete: 'Servidor eliminado.', scan: 'Lista actualizada.',
    install: 'Contenido instalado.', upload: 'Contenido instalado.', setup: 'Setup agregado.', restartServer: 'Servidor reiniciado.',
    restartSession: 'Se pidió reiniciar la sesión.', skip: 'Se pidió pasar de sesión.', kick: 'Se pidió expulsar al piloto.', broadcast: 'Mensaje enviado.'
};

function note(text = '', error = false) {
    const box = $('#acNote');
    if (!box) return;
    box.hidden = !text;
    box.textContent = text;
    box.classList.toggle('error', error);
}

function refresh() {
    const on = online();
    const lock = Boolean(pending) || !on;
    $$('#view-servidores button[data-action], [data-view-actions="servidores"] button, [data-ac-modal] button[data-send]').forEach((b) => (b.disabled = lock || b.hasAttribute('data-blocked')));
    const pc = $('#acPc');
    if (!pc) return;
    const at = state?.at?.toMillis();
    pc.className = on ? 'is-gain' : 'is-loss';
    pc.textContent = on ? 'CONECTADA' : 'SIN CONEXIÓN';
    $('#acPcNote').textContent = demo ? 'DEMO, SIN RIGS' : on ? 'LISTA PARA ÓRDENES' : at ? `ÚLTIMA SEÑAL ${new Date(at).toLocaleString('es-HN', { dateStyle: 'short', timeStyle: 'short' })}` : 'TODAVÍA NO SE CONECTÓ';
    $('#acOffline').hidden = on;
}

function finish(action, result) {
    clearTimeout(timeout);
    pending = null;
    if (result.failed) {
        note(result.message, true);
        // La ventana tapa el aviso de la página.
        if (modalSend) toast(result.message, 'error', 7000);
    } else {
        note();
        toast(DONE[action] || result.message);
        if (modalSend) closeModal();
    }
    modalSend = false;
    render();
}

let pendingAction = '';

async function send(action, payload = {}, { fromModal = false } = {}) {
    if (pending) return;
    if (!online()) return toast('La PC del servidor no está conectada.', 'error');
    const id = (pending = crypto.randomUUID());
    pendingAction = action;
    modalSend = fromModal;
    refresh();
    note('Esperando a la PC del servidor…');
    timeout = setTimeout(() => {
        if (pending === id) finish(action, { failed: true, message: 'La PC no confirmó. Fijate cómo quedó antes de repetirlo.' });
    }, action === 'upload' ? 300_000 : 65_000);
    try {
        if (demo) return finish(action, simulate(action, payload));
        await setDoc(doc(db, 'acLan', 'request'), { action, payload, id, uid: auth.currentUser.uid, at: serverTimestamp(), issued: new Date() });
    } catch (error) {
        console.error('[SERVIDORES]', error);
        if (pending === id) finish(action, { failed: true, message: 'No se pudo enviar. Puede haber otra orden esperando, o faltan las reglas de Firestore.' });
    }
}

/* ---------------- tarjetas ---------------- */

const sessionsOf = (s) => [
    ['PRÁCTICA', s.practice, 'min'],
    ['CLASIFICACIÓN', s.qualify, 'min'],
    ['CARRERA', s.laps, s.laps === 1 ? 'vuelta' : 'vueltas']
].filter(([, value]) => value);

function carsText(s) {
    // De un perfil de Content Manager solo se sabe qué autos lleva, no cuántos.
    const list = s.cm ? s.entries.map((e) => ({ model: e.model })) : gridOf(s.entries, s.clients);
    return list.map(({ model, total }) => `<li>${total ? `<b>${total}</b>` : ''}${esc(carName(state.library, model))}</li>`).join('');
}

function raceHtml(s, info) {
    if (!info) return '<div class="sv-race"><p>Actualizá el agente en la PC del servidor para ver los pilotos y la conexión.</p></div>';
    const invites = invitesOf(state.addresses, s.http);
    const trouble = !info.http
        ? 'Todavía no contesta. Si acaba de arrancar esperá unos segundos; si sigue igual, revisá los puertos y server.log en esa PC.'
        : !info.udp ? 'Está corriendo, pero no aparece en la lista LAN de Content Manager. Entrá con la invitación, o revisá el firewall.' : '';
    const drivers = info.drivers || [];
    return `<div class="sv-race">
        ${trouble ? `<p class="sv-trouble">${trouble}</p>` : ''}
        ${info.plugin ? `<section><h4>EN PISTA <span>${drivers.length} de ${s.clients}</span></h4>
            ${drivers.length ? `<ul class="sv-drivers">${drivers.map((d) => `<li><b>${d.slot + 1}</b><span><strong>${esc(d.name || 'Sin nombre')}</strong>${d.model ? `<small>${esc(carName(state.library, d.model))}</small>` : ''}</span>${button('kick', 'EXPULSAR', 'mini', `data-token="${esc(d.token)}" aria-label="Expulsar a ${esc(d.name)}"`)}</li>`).join('')}</ul>` : '<p>Todavía no entró nadie.</p>'}
            <div class="sv-buttons">${button('broadcast', 'MENSAJE A TODOS')}${button('restartSession', 'REINICIAR SESIÓN')}${button('skip', 'SIGUIENTE SESIÓN')}</div></section>` : ''}
        ${info.http ? `<section><h4>ENTRAR DESDE UN RIG</h4>${invites.length
            ? invites.map((x) => `<div class="sv-invite"><code>${esc(x.address)}</code>${button('invite', 'COPIAR INVITACIÓN', 'ghost', `data-url="${esc(x.link)}"`)}<a class="ghost" href="${esc(x.open)}">ABRIR EN CONTENT MANAGER</a></div>`).join('')
            : '<p>No se encontró la IP de esa PC en la red del local.</p>'}
            <p>El rig tiene que estar en la misma red y tener instalados el auto y la pista.</p></section>` : ''}
    </div>`;
}

function serverHtml(s) {
    const live = state.running.includes(s.id);
    const info = live ? state.details?.[s.id] : null;
    const { label, tone } = serverState(live, info);
    const problem = live ? '' : startProblem(s, state.servers, state.running);
    const error = state.errors?.[s.id];
    return `<article class="sv ${tone}" data-server="${esc(s.id)}">
        <header><span class="sv-state">${label}</span><h3>${esc(titleOf(s))}</h3>
            <p class="sv-track">${esc(trackName(state.library, s.track))}</p></header>
        <div class="sv-buttons">${live
            ? `${info ? button('restartServer', 'REINICIAR') : ''}${button('stop', 'DETENER', 'danger')}`
            : `${s.cm ? '' : button('edit', 'EDITAR')}${button('start', 'INICIAR', 'primary', problem ? `data-blocked title="${esc(problem)}"` : '')}`}</div>
        <dl class="sv-facts"><div><dt>PLAZAS</dt><dd>${s.clients}</dd></div>${sessionsOf(s).map(([name, value, unit]) => `<div><dt>${name}</dt><dd>${value}<small> ${unit}</small></dd></div>`).join('')}</dl>
        <ul class="sv-cars">${carsText(s)}</ul>
        ${problem ? `<p class="sv-trouble">No se puede iniciar ahora. ${esc(problem)}</p>` : ''}
        ${error ? `<p class="sv-trouble">${esc(error)}</p>` : ''}
        ${live ? raceHtml(s, info) : ''}
        <details data-keep="tec-${esc(s.id)}"><summary>Datos técnicos</summary><p>${s.cm ? `Perfil de Content Manager, carpeta ${esc(s.folder)}. Se edita allá. En la lista LAN sale como ${esc(s.name)}.<br>` : ''}Pista: ${esc(s.track)}<br>Autos: ${[...new Set(s.entries.map((e) => e.model))].map(esc).join(', ')}<br>TCP ${s.tcp || s.port}, UDP ${s.port}, HTTP ${s.http}</p></details>
    </article>`;
}

const painted = new Map();

/* Solo lo que cambió: el estado llega cada 15 segundos y no debe cerrar ni mover nada. */
function paint(id, html) {
    const box = $(id);
    if (!box || painted.get(id) === html) return;
    painted.set(id, html);
    const open = [...box.querySelectorAll('details[open][data-keep]')].map((d) => d.dataset.keep);
    box.innerHTML = html;
    box.querySelectorAll('details[data-keep]').forEach((d) => (d.open = open.includes(d.dataset.keep)));
}

function render() {
    if (!$('#acList')) return;
    if (!state) return refresh();
    const { servers, running, library } = state;
    const drivers = running.reduce((sum, id) => sum + (state.details?.[id]?.drivers?.length || 0), 0);
    const seats = seatsInUse(servers, running);
    const cars = carsOf(library);
    const tracks = tracksOf(library);
    paint('#acNumbers', `<div class="metric"><span>EN MARCHA</span><strong>${running.length}</strong><small>DE ${plural(servers.length, 'SERVIDOR', 'SERVIDORES')}</small></div>
        <div class="metric"><span>PLAZAS OCUPADAS</span><strong>${seats}</strong><small>DE ${MAX_RIGS} RIGS</small></div>
        <div class="metric"><span>PILOTOS EN PISTA</span><strong>${drivers}</strong><small>${drivers ? 'CONECTADOS AHORA' : 'NADIE CONECTADO'}</small></div>`);
    paint('#acWarnings', [
        !hasNames(library) && 'El agente de la PC es viejo: los nombres de autos y pistas salen de las carpetas. Copiale la versión nueva para ver los originales.',
        state.cmWarnings?.length && `Content Manager: no se pudo leer ${state.cmWarnings.join(', ')}.`
    ].filter(Boolean).map((text) => `<p class="sv-trouble">${esc(text)}</p>`).join(''));
    paint('#acList', sortServers(servers, running).map(serverHtml).join('') || '<p class="day-empty">Todavía no hay servidores. Creá el primero con NUEVO SERVIDOR.</p>');
    paint('#acCatalog', `<summary>AUTOS Y PISTAS <span>${plural(cars.length, 'auto', 'autos')}, ${plural(tracks.length, 'pista', 'pistas')}</span></summary>
        <input id="acSearch" type="search" placeholder="Buscar auto o pista" aria-label="Buscar en el contenido">
        <div class="sv-catalog">${[['AUTOS', cars], ['PISTAS', tracks]].map(([title, list]) => `<div><h4>${title}</h4><ul>${list.map((x) => `<li><span>${esc(x.label)}</span><small>${esc(x.id)}</small></li>`).join('') || '<li>Ninguno instalado.</li>'}</ul></div>`).join('')}</div>`);
    paint('#acInstall', `<summary>INSTALAR MODS Y SETUPS</summary>
        <p class="settings-description">Se instala solo en la PC del servidor; en los rigs hay que instalarlo aparte. Detené los servidores antes.</p>
        <div class="sv-forms">
            <div><h4>SUBIR UN MOD</h4><label>ZIP DE HASTA 512 MB<input type="file" id="acUpload" accept=".zip"></label><small class="field-hint">Un auto o una pista por ZIP, con content/cars o content/tracks adentro.</small>${button('upload', 'SUBIR E INSTALAR')}</div>
            <div><h4>DESDE LA PC</h4>${library.packages.length ? `<label>ZIP EN SERVER/INBOX<select id="acZip">${options(library.packages.map((x) => ({ id: x, label: x })))}</select></label>${button('install', 'INSTALAR')}` : '<p class="settings-description">No hay ningún ZIP en la carpeta server/inbox de esa PC.</p>'}</div>
            <div><h4>AGREGAR UN SETUP</h4><label>AUTO<select id="acModel">${options(cars)}</select></label><label>ARCHIVO .INI<input type="file" id="acFile" accept=".ini"></label>${button('setup', 'AGREGAR')}</div>
        </div>`);
    refresh();
}

/* ---------------- crear y editar ---------------- */

function edit(s) {
    const { library } = state;
    const cars = carsOf(library);
    if (!cars.length || !library.tracks.length) return toast('Primero instalá al menos un auto y una pista.', 'error');
    const base = s || { name: '', clients: MAX_RIGS, track: '', practice: 15, qualify: 5, laps: 8, random: true, entries: [{}], ...freePorts(state.servers) };
    const number = (key, label, min, max, hint = '') => `<label>${label}<input required type="number" inputmode="numeric" name="${key}" min="${min}" max="${max}" value="${base[key]}">${hint ? `<small class="field-hint">${hint}</small>` : ''}</label>`;
    modal(`<div data-ac-modal><span class="eyebrow">ASSETTO CORSA</span><h2>${s ? 'EDITAR SERVIDOR' : 'NUEVO SERVIDOR'}</h2>
        <form id="acForm">
            <label>NOMBRE<input name="name" maxlength="55" required value="${esc(base.name)}" placeholder="Carrera de la noche"></label>
            <div class="form-row pc-wide"><label>PISTA<select name="track">${options(tracksOf(library), base.track)}</select></label>${number('clients', 'PLAZAS', 1, MAX_RIGS)}</div>
            <div class="form-row three">${number('practice', 'PRÁCTICA (MIN)', 1, 180)}${number('qualify', 'CLASIFICACIÓN (MIN)', 0, 180, '0: sin clasificación')}${number('laps', 'CARRERA (VUELTAS)', 0, 200, '0: sin carrera')}</div>
            <div class="sv-grid-head"><h4>AUTOS</h4><button type="button" class="mini" id="acAdd">AGREGAR AUTO</button></div>
            <div id="acEntries"></div>
            <p class="sv-preview" id="acPreview" aria-live="polite"></p>
            <label class="check"><input type="checkbox" name="random"${base.random !== false ? ' checked' : ''}>SKINS AL AZAR EN CADA INICIO</label>
            <details class="sv-ports"><summary>Puertos</summary><div class="form-row">${number('port', 'JUEGO (TCP Y UDP)', 1024, 65535)}${number('http', 'HTTP', 1024, 65535)}</div></details>
            <p class="message-error" id="acFormError" role="alert" hidden></p>
            <button class="primary" type="submit" data-send>GUARDAR SERVIDOR</button>
        </form>
        ${s ? '<button type="button" class="link-btn" id="acDelete" data-send>Eliminar este servidor</button>' : ''}</div>`);
    const form = $('#acForm');
    const box = $('#acEntries');
    const fields = form.elements;
    const read = () => [...box.children].map((row) => Object.fromEntries([...row.querySelectorAll('select')].map((x) => [x.dataset.key, x.value])));

    function preview() {
        const clients = fields.clients.valueAsNumber || 0;
        const grid = gridOf(read(), clients);
        $('#acPreview').textContent = grid.length ? `Parrilla: ${grid.map((x) => `${x.total} ${carName(library, x.model)}`).join(', ')}` : '';
        $('#acAdd').disabled = box.childElementCount >= Math.min(MAX_RIGS, clients);
        for (const x of box.querySelectorAll('[data-key=skin]')) x.closest('label').hidden = fields.random.checked;
        for (const x of box.querySelectorAll('[data-remove]')) x.hidden = box.childElementCount === 1;
    }

    function add(entry = {}) {
        const row = document.createElement('div');
        row.className = 'sv-entry';
        row.innerHTML = `<label>AUTO<select data-key="model">${options(cars, entry.model)}</select></label><label>SKIN<select data-key="skin"></select></label><label>SETUP FIJO<select data-key="setup"></select></label><button type="button" class="mini" data-remove>QUITAR</button>`;
        const [model, skin, setup] = row.querySelectorAll('select');
        const fill = (from) => {
            const data = library.cars[model.value] || { skins: [], setups: [] };
            skin.innerHTML = options(data.skins.map((id) => ({ id, label: skinName(id) })), from.skin, 'Primera');
            setup.innerHTML = options(data.setups.map((id) => ({ id, label: setupName(id) })), from.setup, 'Libre');
            setup.disabled = !data.setups.length && !from.setup;
        };
        fill(entry);
        model.onchange = () => fill({});
        row.querySelector('[data-remove]').onclick = () => { row.remove(); preview(); };
        box.append(row);
    }

    base.entries.forEach(add);
    preview();
    refresh();
    form.addEventListener('input', () => { $('#acFormError').hidden = true; preview(); });
    form.addEventListener('change', preview);
    $('#acAdd').onclick = () => { add(); preview(); };
    // Un puerto mal puesto adentro de lo cerrado no se vería.
    form.addEventListener('invalid', (event) => { const d = event.target.closest('details'); if (d) d.open = true; }, true);
    form.onsubmit = (event) => {
        event.preventDefault();
        const p = { id: s?.id || crypto.randomUUID(), name: fields.name.value.trim(), track: fields.track.value, random: fields.random.checked, entries: read() };
        for (const x of form.querySelectorAll('input[type=number]')) p[x.name] = x.valueAsNumber;
        const problem = formProblem(p, library);
        $('#acFormError').hidden = !problem;
        $('#acFormError').textContent = problem;
        if (!problem) send('save', p, { fromModal: true });
    };
    $('#acDelete')?.addEventListener('click', async () => {
        if (await confirmDialog({ title: '¿ELIMINAR EL SERVIDOR?', message: `Se borra ${titleOf(s)}. Los autos y las pistas quedan instalados.`, confirmLabel: 'ELIMINAR', danger: true })) send('delete', { id: s.id }, { fromModal: true });
    });
    if (!s) fields.name.focus();
}

function openMessage(s, instance) {
    modal(`<div data-ac-modal><span class="eyebrow">${esc(titleOf(s))}</span><h2>MENSAJE A TODOS</h2>
        <form id="acMessage"><label>LES SALE EN PANTALLA<input name="text" maxlength="100" required autocomplete="off" placeholder="Última vuelta"></label>
        <button class="primary" type="submit" data-send>ENVIAR</button></form></div>`);
    const form = $('#acMessage');
    form.elements.text.focus();
    form.onsubmit = (event) => {
        event.preventDefault();
        const text = form.elements.text.value.trim();
        if (!text) return;
        if (text.startsWith('/')) return toast('El mensaje no puede empezar con /.', 'error');
        send('broadcast', { id: s.id, instance, text }, { fromModal: true });
    };
}

/* ---------------- contenido ---------------- */

async function uploadMod() {
    const file = $('#acUpload').files[0];
    if (!file || !/\.zip$/i.test(file.name) || !file.size || file.size > 512 * MB) return note('Elegí un ZIP de hasta 512 MB.', true);
    if (!(await confirmDialog({ title: '¿INSTALAR EL MOD?', message: `${file.name} se instala en la PC del servidor. Usá solo mods de confianza.`, confirmLabel: 'INSTALAR' }))) return;
    if (pending || !state) return;
    if (demo) return send('upload');
    const key = (pending = crypto.randomUUID());
    pendingAction = 'upload';
    refresh();
    try {
        const target = ref(getStorage(auth.app), `ac-mods/${auth.currentUser.uid}/${key}.zip`);
        upload = uploadBytesResumable(target, file, { contentType: 'application/zip' });
        upload.on('state_changed', (s) => pending === key && note(`Subiendo ${file.name}: ${Math.round((100 * s.bytesTransferred) / s.totalBytes)}%. No cambiés de sección.`), () => {});
        await upload;
        if (pending !== key) return;
        upload = pending = null;
        if (!online()) return finish('upload', { failed: true, message: 'La PC del servidor se desconectó durante la carga.' });
        send('upload', { key });
    } catch (error) {
        console.error('[SERVIDORES]', error);
        if (pending === key) finish('upload', { failed: true, message: 'No se pudo subir. Revisá las reglas de Firebase Storage.' });
    }
}

async function addSetup() {
    const file = $('#acFile').files[0];
    const model = $('#acModel').value;
    if (!model || !file || file.size > 65536 || !/\.ini$/i.test(file.name)) return note('Elegí un auto y un archivo .ini de hasta 64 KB.', true);
    send('setup', { filename: file.name, model, text: await file.text() });
}

/* ---------------- clics ---------------- */

const CONFIRM = {
    stop: (s) => ({ title: '¿DETENER EL SERVIDOR?', message: `${titleOf(s)}: se desconectan todos los pilotos.`, confirmLabel: 'DETENER', danger: true }),
    restartServer: (s) => ({ title: '¿REINICIAR EL SERVIDOR?', message: `${titleOf(s)}: se desconectan todos los pilotos y tienen que volver a entrar.`, confirmLabel: 'REINICIAR', danger: true }),
    restartSession: (s) => ({ title: '¿REINICIAR LA SESIÓN?', message: `${titleOf(s)}: la sesión empieza de cero para todos.`, confirmLabel: 'REINICIAR SESIÓN' }),
    skip: (s) => ({ title: '¿PASAR A LA SIGUIENTE SESIÓN?', message: `${titleOf(s)}: la sesión actual termina ya.`, confirmLabel: 'PASAR' }),
    kick: (s, driver) => ({ title: '¿EXPULSAR AL PILOTO?', message: `${driver.name || 'Sin nombre'} sale de ${titleOf(s)}.`, confirmLabel: 'EXPULSAR', danger: true })
};

async function onClick(event) {
    const b = event.target.closest('button[data-action]');
    if (!b || pending) return;
    const { action } = b.dataset;
    const s = serverBy(b.closest('[data-server]')?.dataset.server);
    if (action === 'invite') {
        try {
            await navigator.clipboard.writeText(b.dataset.url);
            toast('Invitación copiada. Abrila en el rig.');
        } catch {
            modal(`<h2>INVITACIÓN</h2><label>COPIALA Y ABRILA EN EL RIG<input readonly value="${esc(b.dataset.url)}" onfocus="this.select()"></label>`);
        }
        return;
    }
    if (action === 'scan') return send(action);
    if (action === 'upload') return uploadMod();
    if (action === 'setup') return addSetup();
    if (action === 'install') {
        const filename = $('#acZip').value;
        if (await confirmDialog({ title: '¿INSTALAR EL MOD?', message: `${filename} se instala en la PC del servidor. Usá solo mods de confianza.`, confirmLabel: 'INSTALAR' })) send(action, { filename });
        return;
    }
    if (!s) return;
    if (action === 'edit') return edit(s);
    if (action === 'start') return send(action, { id: s.id });
    const info = state.details?.[s.id];
    if (action === 'broadcast') return openMessage(s, info.instance);
    const driver = action === 'kick' && info.drivers.find((d) => d.token === b.dataset.token);
    if (action === 'kick' && !driver) return;
    // Lo que se confirma es esta instancia y este piloto, aunque llegue otro estado mientras tanto.
    const payload = { id: s.id, ...(info && { instance: info.instance }), ...(driver && { token: driver.token }) };
    if (await confirmDialog(CONFIRM[action](s, driver))) send(action, payload);
}

function onSearch(event) {
    if (event.target.id !== 'acSearch') return;
    const text = event.target.value.trim().toLowerCase();
    $$('.sv-catalog li').forEach((li) => (li.hidden = !li.textContent.toLowerCase().includes(text)));
}

view.addEventListener('click', onClick);
view.addEventListener('input', onSearch);
$('#newServerBtn').onclick = () => edit();
$('#scanServersBtn').onclick = () => send('scan');

export function manageServers(open) {
    // Tocar otra vez la sección no corta una orden ni una carga en curso.
    if (open && close) return;
    close?.();
    if (!open) return;
    painted.clear();
    view.innerHTML = `<div class="sv-metrics"><div class="metric"><span>PC DEL SERVIDOR</span><strong id="acPc">…</strong><small id="acPcNote"></small></div><div id="acNumbers"></div></div>
        <p id="acOffline" class="sv-trouble" hidden>Encendé la PC del servidor y abrí Iniciar.cmd en la carpeta del agente. Mientras tanto no se pueden dar órdenes.</p>
        <p id="acNote" class="sv-note" role="status" hidden></p>
        <div id="acWarnings"></div><div id="acList" class="sv-list"></div>
        <details class="card" id="acCatalog"></details><details class="card" id="acInstall"></details>`;
    const timer = setInterval(refresh, 5000);
    let unsubscribe;
    if (demo) {
        state = sample();
        render();
    } else {
        refresh();
        unsubscribe = onSnapshot(
            doc(db, 'acLan', 'status'),
            (snap) => {
                state = snap.data();
                if (pending && state?.result?.id === pending) finish(pendingAction, state.result);
                else render();
            },
            () => note('No se pudo leer el estado de la PC. Faltan publicar las reglas de Firestore (acLan).', true)
        );
    }
    close = () => {
        upload?.cancel();
        upload = null;
        unsubscribe?.();
        clearInterval(timer);
        clearTimeout(timeout);
        if ($('[data-ac-modal]')) closeModal();
        state = pending = close = null;
        modalSend = false;
        view.replaceChildren();
    };
}
