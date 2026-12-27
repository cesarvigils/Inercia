import { getStorage, ref, uploadBytesResumable } from 'firebase/storage';
import '../css/servers.css';
import { doc, onSnapshot, setDoc, serverTimestamp } from 'firebase/firestore';
import { db, auth } from '../firebase-config.js';
import { esc } from './html-safety.js';

const demo = __AC_DEMO__;
const view = document.querySelector('#view-servidores');
const el = (id) => view.querySelector('#ac-' + id);
const options = (items, value) =>
    items
        .map(
            (x) =>
                `<option value="${esc(x)}" ${x === value ? 'selected' : ''}>${esc(x || 'Predeterminado')}</option>`,
        )
        .join('');
const button = (action, label, style = '') =>
    `<button type="button" class="${style}" data-action="${action}">${label}</button>`;
let close, state, pending, timeout, upload;
const online = () => state && (demo || Date.now() - state.at?.toMillis() < 45000);

function sample() {
    return (
        JSON.parse(localStorage.getItem('ac.demo')) || {
            library: {
                cars: {
                    bmw_m3_e30: { skins: ['01', '02', '03'], setups: [] },
                    ks_mazda_mx5_cup: { skins: ['red', 'blue'], setups: [] },
                },
                tracks: ['monza', 'imola', 'spa'],
                packages: ['demo_gt.zip'],
            },
            servers: [
                {
                    id: crypto.randomUUID(),
                    name: 'Inercia LAN',
                    clients: 10,
                    track: 'monza',
                    port: 9600,
                    http: 8081,
                    practice: 15,
                    qualify: 5,
                    laps: 8,
                    random: true,
                    entries: [{ model: 'bmw_m3_e30', skin: '', setup: '' }],
                },
            ],
            running: [],
        }
    );
}

function simulate(action, p) {
    const { running, servers, library } = state;
    if (action === 'start') {
        const active = servers.filter((s) => running.includes(s.id) || s.id === p.id);
        const ports = active.flatMap((s) => [s.port, s.http]);
        if (active.reduce((n, s) => n + s.clients, 0) > 10 || new Set(ports).size !== ports.length)
            throw Error('Revisá los puertos y el límite de 10 rigs simultáneos.');
        running.push(p.id);
    }
    if (action === 'stop') state.running = running.filter((id) => id !== p.id);
    if (action === 'delete') state.servers = servers.filter((s) => s.id !== p.id);
    if (action === 'save') state.servers = [...servers.filter((s) => s.id !== p.id), p];
    if (action === 'install' || action === 'upload') {
        library.cars.demo_gt = { skins: ['01', '02'], setups: [] };
        library.packages = [];
    }
    if (action === 'setup') library.cars[p.model].setups.push(p.model + '__' + p.filename);
    localStorage.setItem('ac.demo', JSON.stringify(state));
    return { message: 'Cambio simulado en este navegador.' };
}

function refresh() {
    el('status').textContent = demo
        ? 'DEMO · Sin conexión a los rigs'
        : online()
          ? 'Bot conectado'
          : 'Bot sin conexión';
    el('status').classList.toggle('live', !!online());
    view.querySelectorAll('button').forEach(
        (b) => (b.disabled = !!pending || (!online() && b.dataset.action !== 'cancel')),
    );
}

function finish(result) {
    clearTimeout(timeout);
    pending = null;
    el('msg').textContent = result.message;
    if (!result.failed) el('editor').replaceChildren();
    render();
}

async function send(action, payload = {}) {
    if (!online() || pending) return;
    const id = (pending = crypto.randomUUID());
    refresh();
    el('msg').textContent = 'Esperando respuesta del bot…';
    timeout = setTimeout(() => {
        if (pending === id)
            finish({ failed: true, message: 'Sin confirmación. Verificá el estado antes de repetir.' });
    }, action === "upload" ? 300000 : 65000);
    try {
        if (demo) return finish(simulate(action, payload));
        await setDoc(doc(db, 'acLan', 'request'), {
            action,
            payload,
            id,
            uid: auth.currentUser.uid,
            at: serverTimestamp(),
            issued: new Date(),
        });
    } catch (e) {
        if (pending === id)
            finish({
                failed: true,
                message: demo
                    ? e.message
                    : 'No se pudo enviar. Revisá permisos o si hay otra solicitud pendiente.',
            });
    }
}

function render() {
    if (!state) return refresh();
    const { servers, running, library } = state;
    el('stats').textContent =
        `${running.length} en ejecución · ${Object.keys(library.cars).length} autos · ${library.tracks.length} circuitos y variantes`;
    el('list').innerHTML =
        servers
            .map((s, i) => {
                const live = running.includes(s.id);
                return `<article class="ac-server" data-index="${i}"><div>
            <span class="ac-state ${live ? 'live' : ''}">${live ? 'EN EJECUCIÓN' : 'DETENIDO'}</span>
            <h3>${esc(s.name)}</h3><b>${esc(s.track)} · ${s.clients} plazas</b>
            <p class="ac-sub">${s.entries.map((e) => esc(e.model)).join(' / ')} · TCP/UDP ${s.port} · HTTP ${s.http}</p>
            <p class="ac-sub">Práctica ${s.practice} min · Clasificación ${s.qualify} min · Carrera ${s.laps} vueltas</p>
            ${esc(state.errors?.[s.id])}</div><div class="ac-actions">
            ${live ? button('stop', 'Detener', 'ac-danger') : button('start', 'Iniciar', 'primary') + button('edit', 'Editar') + button('delete', 'Eliminar', 'ac-danger')}</div></article>`;
            })
            .join('') || '<p class="ac-box">Creá el primer servidor para la pista.</p>';
    const signature = JSON.stringify(library);
    if (el('content').dataset.version !== signature) {
        el('content').dataset.version = signature;
        el('content').innerHTML =
            `<p class="ac-sub">Subí un ZIP con content/cars o content/tracks, o usá la bandeja local server/inbox. Solo se instala en el bot. Detené las sesiones antes de instalar.</p>
            <div class="ac-grid"><label>Mod · máximo 512 MB<input type="file" id="ac-upload" accept=".zip"></label><div class="ac-actions">${button('upload', 'Subir e instalar', 'primary')}</div></div>
            <div class="ac-grid"><label>Bandeja local<select id="ac-zip">${options(library.packages)}</select></label>
            <div class="ac-actions">${button('scan', 'Actualizar')}${library.packages.length ? button('install', 'Instalar ZIP') : ''}</div></div>
            <div class="ac-grid"><label>Auto<select id="ac-model">${options(Object.keys(library.cars))}</select></label>
            <label>Setup (.ini)<input type="file" id="ac-file" accept=".ini"></label>
            <div class="ac-actions">${button('setup', 'Agregar setup')}</div></div>`;
    }
    refresh();
}

function edit(s = {}) {
    const { cars, tracks } = state.library;
    if (!Object.keys(cars).length || !tracks.length) {
        el('msg').textContent = 'Instalá al menos un auto y un circuito en Contenido.';
        return;
    }
    const number = (key, label, value, min, max) =>
        `<label>${label}<input required type="number" name="${key}" min="${min}" max="${max}" value="${s[key] ?? value}"></label>`;
    el('editor').innerHTML =
        `<form class="ac-box"><div class="ac-bar"><strong>${s.id ? 'Editar' : 'Nuevo'} servidor</strong>${button('cancel', 'Cerrar')}</div>
    <div class="ac-grid"><label>Nombre<input name="name" maxlength="55" required value="${esc(s.name)}"></label>
    <label>Circuito<select name="track">${options(tracks, s.track)}</select></label>
    ${number('clients', 'Plazas', 10, 1, 10)}${number('port', 'TCP / UDP', 9600, 1024, 65535)}${number('http', 'HTTP', 8081, 1024, 65535)}</div>
    <div class="ac-grid">${number('practice', 'Práctica · min', 15, 1, 180)}${number('qualify', 'Clasificación · min', 5, 0, 180)}${number('laps', 'Carrera · vueltas', 8, 0, 200)}</div>
    <p class="ac-sub">Usá 0 para omitir clasificación o carrera. Los autos se repiten en orden hasta llenar las plazas.</p>
    <div id="ac-grid"></div><div class="ac-bar">${button('add', '+ Auto')}
    <span><input type="checkbox" aria-label="Skins aleatorios" name="random" ${s.random !== false ? 'checked' : ''}> Skins aleatorios al iniciar</span>
    <button class="primary">Guardar servidor</button></div></form>`;
    const form = el('editor').firstElementChild;
    function add(entry = {}) {
        if (el('grid').childElementCount >= 10) return;
        const row = document.createElement('div');
        row.className = 'ac-grid';
        row.innerHTML = `<label>Auto<select>${options(Object.keys(cars), entry.model)}</select></label><label>Skin<select></select></label><label>Setup fijo<select></select></label>${button('remove', 'Quitar')}`;
        const [model, skin, setup] = row.querySelectorAll('select');
        model.onchange = () => {
            const data = cars[model.value];
            skin.innerHTML = options(['', ...data.skins], entry.skin);
            skin.disabled = form.elements.random.checked;
            setup.innerHTML = options(['', ...data.setups], entry.setup);
        };
        model.onchange();
        row.querySelector('button').onclick = () => {
            if (el('grid').childElementCount > 1) row.remove();
        };
        el('grid').append(row);
    }
    (s.entries || [{}]).forEach(add);
    form.querySelector('[data-action=add]').onclick = () => add();
    form.elements.random.onchange = () =>
        el('grid')
            .querySelectorAll('label:nth-child(2) select')
            .forEach((x) => (x.disabled = form.elements.random.checked));
    form.onsubmit = (e) => {
        e.preventDefault();
        const p = Object.fromEntries(new FormData(form));
        for (const x of form.querySelectorAll('input[type=number]')) p[x.name] = x.valueAsNumber;
        p.random = form.elements.random.checked;
        p.id = s.id || crypto.randomUUID();
        p.entries = Array.from(el('grid').children, (row) => {
            const [model, skin, setup] = Array.from(row.querySelectorAll('select'), (x) => x.value);
            return { model, skin, setup };
        });
        if (p.entries.length > p.clients || p.port === p.http || !p.name.trim()) {
            el('msg').textContent = 'Revisá el nombre, los puertos y la cantidad de autos por plaza.';
            return;
        }
        send('save', p);
    };
    form.elements.name.focus();
}

async function uploadMod() {
    const file = el('upload').files[0];
    if (!file || !/\.zip$/i.test(file.name) || !file.size || file.size > 512 * 1024 * 1024) {
        el('msg').textContent = 'Seleccioná un ZIP de hasta 512 MB.';
        return;
    }
    if (!confirm('¿Instalar este ZIP de confianza en el bot?')) return;
    if (demo) return send('upload');
    const key = crypto.randomUUID();
    pending = key;
    refresh();
    try {
        const target = ref(getStorage(auth.app), 'ac-mods/' + auth.currentUser.uid + '/' + key + '.zip');
        upload = uploadBytesResumable(target, file, { contentType: 'application/zip' });
        upload.on('state_changed', (s) => {
            if (pending === key)
                el('msg').textContent =
                    'Subiendo ZIP · ' + Math.round((100 * s.bytesTransferred) / s.totalBytes) + '%';
        });
        await upload;
        if (pending !== key) return;
        upload = pending = null;
        if (!online()) return finish({ failed: true, message: 'El bot perdió conexión durante la carga.' });
        send('upload', { key });
    } catch {
        if (pending === key) finish({ failed: true, message: 'Error al subir. Revisá Firebase Storage.' });
    }
}

async function click(event) {
    const b = event.target.closest('button');
    if (!b || pending) return;
    const action = b.dataset.action;
    const s = state?.servers[b.closest('article')?.dataset.index];
    if (action === 'cancel') el('editor').replaceChildren();
    if (action === 'edit' || action === 'new') edit(s);
    if (action === 'scan') send(action);
    if (action === 'upload') uploadMod();
    if (action === 'install' && confirm('¿Instalar este ZIP de confianza en el bot?'))
        send(action, { filename: el('zip').value });
    if (action === 'setup') {
        const file = el('file').files[0],
            model = el('model').value;
        if (!model || !file || file.size > 65536 || !/\.ini$/i.test(file.name)) {
            el('msg').textContent = 'Elegí un auto y un archivo .ini de hasta 64 KB.';
            return;
        }
        send(action, { filename: file.name, model, text: await file.text() });
    }
    if (
        s &&
        (action === 'start' ||
            (['stop', 'delete'].includes(action) && confirm('¿' + b.textContent + ' ' + s.name + '?')))
    )
        send(action, { id: s.id });
}

export function manageServers(open) {
    close?.();
    if (!open) return;
    view.innerHTML = `<div class="ac-bar"><div><strong>8 Standard · 2 Premium</strong><div id="ac-stats" class="ac-sub"></div></div>
    <div class="ac-actions"><span id="ac-status" class="ac-state"></span>${button('new', '+ Nuevo servidor', 'primary')}</div></div>
    <div role="status" id="ac-msg"></div><div id="ac-editor"></div><div id="ac-list"></div>
    <details class="ac-box"><summary>Contenido · Mods y setups</summary><div id="ac-content"></div></details>`;
    view.onclick = click;
    const timer = setInterval(refresh, 5000);
    refresh();
    let unsubscribe;
    if (demo) {
        state = sample();
        render();
    } else {
        unsubscribe = onSnapshot(
            doc(db, 'acLan', 'status'),
            (snap) => {
                state = snap.data();
                if (pending && state?.result?.id === pending) finish(state.result);
                else render();
            },
            () => {
                el('msg').textContent = 'No se pudo leer el estado del bot. Revisá las reglas de Firestore.';
            },
        );
    }
    close = () => {
        upload?.cancel();
        upload = null;
        unsubscribe?.();
        clearInterval(timer);
        clearTimeout(timeout);
        state = pending = close = null;
        view.replaceChildren();
        view.onclick = null;
    };
}
