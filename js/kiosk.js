/*
 * KIOSCO de accesos (kiosk.html): pantalla vertical táctil 1080x1920 con el
 * lector RFID, que escribe el código como un teclado. No lee la base de
 * datos: le pregunta todo al servidor (`api`).
 *
 * Sin internet guarda cada pasada en este aparato y la sube después. Para
 * eso recuerda solo el primer nombre de cada tarjeta.
 */

import { PIN_LENGTH, createScanner, initials, pinProblem, waitLabel } from './access-logic.js';
import { TIME_ZONE, ftimeCustomer } from './format.js';
import { esc } from './html-safety.js';

// El servidor de verdad todavía no existe: el kiosco solo se arma con el demo.
const api = await import('../demo/kiosk-server.js');

const root = document.querySelector('#kiosk');
const screen = document.querySelector('#screen');
const lights = [...document.querySelectorAll('#lights i')];
const RESULT_MS = 7000;
const PIN_IDLE_MS = 20_000;

let timer = null;
// Cada tarjeta nueva invalida lo que siguiera esperando la anterior.
let turn = 0;

/* ---------- este aparato ---------- */

const load = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
const store = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
const queue = () => load('kiosk:queue', []);

function enqueue(item) {
    const saved = store('kiosk:queue', [...queue(), { ...item, at: Date.now() }]);
    showNetwork(false);
    return saved;
}

function showNetwork(online) {
    const n = queue().length;
    const bar = document.querySelector('#network');
    bar.hidden = online && !n;
    bar.textContent = `${online ? 'SUBIENDO' : 'SIN INTERNET'}${n ? ` · ${n} POR SUBIR` : ''}`;
}

let syncing = false;
async function sync() {
    if (syncing) return;
    syncing = true;
    try {
        for (let [item] = queue(); item; [item] = queue()) {
            await (item.pin ? api.enterPin : api.tap)({ ...item, offline: true });
            store('kiosk:queue', queue().slice(1));
        }
        store('kiosk:names', await api.names());
        showNetwork(true);
    } catch (error) {
        if (!error.offline) console.error('[KIOSCO]', error);
        showNetwork(false);
    } finally {
        syncing = false;
    }
}

/* ---------- sonido ---------- */

let audio = null;
function beep(notes) {
    try {
        audio ??= new AudioContext();
        audio.resume();
        notes.forEach(([hz, start, length]) => {
            const osc = audio.createOscillator();
            const gain = audio.createGain();
            osc.frequency.value = hz;
            gain.gain.setValueAtTime(0.18, audio.currentTime + start);
            gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + start + length);
            osc.connect(gain).connect(audio.destination);
            osc.start(audio.currentTime + start);
            osc.stop(audio.currentTime + start + length);
        });
    } catch {
        // Sin sonido el kiosco funciona igual.
    }
}
const GOOD = [[880, 0, 0.12], [1320, 0.11, 0.2]];
const BAD = [[220, 0, 0.18], [180, 0.2, 0.3]];

/* ---------- pantallas ---------- */

function show(name, html, { tone = '', lit = 0, back = 0 } = {}) {
    clearTimeout(timer);
    root.dataset.screen = name;
    root.dataset.tone = tone;
    lights.forEach((x, i) => x.classList.toggle('on', i < lit));
    screen.innerHTML = html;
    if (back) timer = setTimeout(idle, back);
}

const part = (options) => new Date().toLocaleString('es-HN', { timeZone: TIME_ZONE, ...options });
const clockText = () => {
    const [h, m] = part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':');
    return [`${h % 12 || 12}:${m}`, h >= 12 ? 'PM' : 'AM'];
};

function idle() {
    turn += 1;
    const [time, half] = clockText();
    show('idle', `
        <p class="date">${esc(part({ weekday: 'long', day: 'numeric', month: 'long' }))}</p>
        <p class="clock"><b>${time}</b><span>${half}</span></p>
        <h1>ACERCÁ TU TARJETA</h1>`);
}

setInterval(() => {
    if (root.dataset.screen !== 'idle') return;
    const [time, half] = clockText();
    screen.querySelector('.clock b').textContent = time;
    screen.querySelector('.clock span').textContent = half;
    screen.querySelector('.date').textContent = part({ weekday: 'long', day: 'numeric', month: 'long' });
    // Se corre unos píxeles para no marcar la pantalla.
    screen.style.translate = `0 ${(new Date().getMinutes() % 5) * 8 - 16}px`;
}, 1000);

const face = ({ name, photo }) => (photo ? `<img class="face" src="${esc(photo)}" alt="" />` : `<div class="face">${esc(initials(name))}</div>`);

function result(tone, html, sound = tone === 'bad' ? BAD : GOOD) {
    beep(sound);
    show('result', html, { tone, lit: lights.length, back: RESULT_MS });
}

const seeDesk = (text) => result('bad', `<h1>PASÁ A RECEPCIÓN</h1><p class="lead">${text}</p>`);
const problem = () => result('bad', '<h1>NO SE PUDO REGISTRAR</h1><p class="lead">Probá otra vez. Si sigue igual, avisá en recepción.</p>');

function welcomeClient(r) {
    const until = r.membership?.until && new Date(r.membership.until).toLocaleDateString('es-HN', { timeZone: TIME_ZONE, day: 'numeric', month: 'long' });
    result('good', `
        ${face(r)}
        <h1>HOLA, ${esc(r.name)}</h1>
        ${r.booking
            ? `<div class="ticket"><span>TU RESERVA DE HOY</span><strong>${esc(ftimeCustomer(r.booking.time))}</strong><p>${esc(r.booking.rigs.join(', '))}, ${esc(waitLabel(r.booking.startsIn))}</p><em>${r.booking.pending ? 'Falta aprobarla: avisá en recepción' : 'Llegada registrada'}</em></div>`
            : '<p class="lead">Hoy no tenés reserva. Consultá en recepción qué simuladores hay libres.</p>'}
        ${r.membership || r.coins != null
            ? `<dl>${r.membership ? `<div><dt>${esc(r.membership.tier)}</dt><dd>${until ? `Hasta el ${esc(until)}` : 'Activa'}</dd></div><div><dt>${esc(r.membership.hoursLeft)} H</dt><dd>Gratis este mes</dd></div>` : ''}${r.coins != null ? `<div><dt>${esc(r.coins)}</dt><dd>Inercia Coins</dd></div>` : ''}</dl>`
            : ''}`);
}

const savedOffline = (name) =>
    result('good', `<h1>${name ? `HOLA, ${esc(name)}` : 'LISTO'}</h1><p class="lead">Quedó registrado. No hay internet: se sube solo cuando vuelva.</p>`);

function staffDone(r) {
    const [time, half] = clockText();
    const word = { in: 'ENTRADA', out: 'SALIDA', repeat: 'YA ESTABA' }[r.move];
    const note = r.move === 'repeat'
        ? `Tu ${r.last === 'in' ? 'entrada' : 'salida'} ya quedó registrada.`
        : r.move === 'in' ? `Buen turno, ${esc(r.name)}.` : `Hasta luego, ${esc(r.name)}.`;
    result(r.move === 'out' ? 'out' : 'good', `${face(r)}<h1>${word}</h1><p class="clock"><b>${time}</b><span>${half}</span></p><p class="lead">${note}</p>`);
}

function locked(until) {
    const minutes = Math.max(1, Math.ceil((until - Date.now()) / 60000));
    result('bad', `<h1>TARJETA BLOQUEADA</h1><p class="lead">Fueron muchos PIN equivocados. Probá en ${minutes} min.</p>`);
}

/* El teclado del PIN. `done(pin)` devuelve un texto si hay que intentar otra vez. */
function askPin(person, { title, hint, done }) {
    let pin = '';
    let busy = false;
    const mine = turn;
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'SALIR', '0', 'BORRAR'];
    show('pin', `
        ${face(person)}
        <h1>${esc(title)}</h1>
        <p class="lead" id="pinHint">${esc(hint)}</p>
        <div class="pad">${keys.map((k) => `<button type="button" data-key="${k}"${k.length > 1 ? ' class="word"' : ''}>${k}</button>`).join('')}</div>`, { back: PIN_IDLE_MS });
    const paint = () => lights.forEach((x, i) => x.classList.toggle('on', i < pin.length));
    screen.querySelector('.pad').onpointerdown = async (event) => {
        const key = event.target.closest('[data-key]')?.dataset.key;
        if (!key || busy) return;
        clearTimeout(timer);
        timer = setTimeout(idle, PIN_IDLE_MS);
        if (key === 'SALIR') return idle();
        pin = key === 'BORRAR' ? pin.slice(0, -1) : (pin + key).slice(0, PIN_LENGTH);
        beep([[660, 0, 0.05]]);
        paint();
        if (pin.length < PIN_LENGTH) return;
        busy = true;
        clearTimeout(timer);
        let again;
        try {
            again = await done(pin);
        } catch (error) {
            console.error('[KIOSCO]', error);
            if (mine === turn) problem();
            return;
        }
        if (mine !== turn || typeof again !== 'string') return;
        beep(BAD);
        screen.querySelector('#pinHint').textContent = again;
        root.dataset.tone = 'bad';
        setTimeout(() => {
            if (mine !== turn) return;
            root.dataset.tone = '';
            pin = '';
            busy = false;
            paint();
            timer = setTimeout(idle, PIN_IDLE_MS);
        }, 700);
    };
}

function enterPin(code, person) {
    askPin(person, {
        title: `HOLA, ${person.name}`,
        hint: 'Escribí tu PIN',
        done: async (pin) => {
            const mine = turn;
            try {
                const r = await api.enterPin({ code, pin });
                if (mine !== turn) return null;
                if (r.ok) return void staffDone(r);
                if (r.lockedUntil) return void locked(r.lockedUntil);
                if (r.gone) return void seeDesk('Esa tarjeta ya no está activa.');
                return `PIN equivocado. Te ${r.left === 1 ? 'queda 1 intento' : `quedan ${r.left} intentos`}.`;
            } catch (error) {
                if (!error.offline) throw error;
                if (!enqueue({ code, pin })) return void problem();
                if (mine === turn) savedOffline(person.name);
                return null;
            }
        }
    });
}

function createPin(code, person, note = `Elegí ${PIN_LENGTH} números que solo vos sepas`) {
    askPin(person, {
        title: 'CREÁ TU PIN',
        hint: note,
        done: async (first) => {
            const bad = pinProblem(first);
            if (bad) return bad;
            askPin(person, {
                title: 'REPETÍ TU PIN',
                hint: 'Escribilo otra vez para confirmar',
                done: async (second) => {
                    if (second !== first) return void createPin(code, person, 'No coincidieron. Elegilo de nuevo');
                    const mine = turn;
                    try {
                        const r = await api.createPin({ code, pin: first });
                        if (mine === turn) r.ok ? staffDone(r) : problem();
                    } catch (error) {
                        if (!error.offline) throw error;
                        if (mine === turn) seeDesk('Para crear tu PIN hace falta internet.');
                    }
                    return null;
                }
            });
            return null;
        }
    });
}

async function onCard(code) {
    const mine = (turn += 1);
    show('reading', '<h1>UN MOMENTO</h1>');
    try {
        const r = await api.tap({ code });
        if (mine !== turn) return;
        if (r.kind === 'client') welcomeClient(r);
        else if (r.kind === 'staff') r.lockedUntil ? locked(r.lockedUntil) : (beep([[880, 0, 0.1]]), r.hasPin ? enterPin(code, r) : createPin(code, r));
        else seeDesk(r.kind === 'blocked' ? 'Esa tarjeta está desactivada.' : 'Esa tarjeta todavía no tiene dueño.');
    } catch (error) {
        if (!error.offline) {
            console.error('[KIOSCO]', error);
            if (mine === turn) problem();
            return;
        }
        const known = load('kiosk:names', {})[code];
        if (known?.staff && known.hasPin) {
            if (mine === turn) enterPin(code, known);
            showNetwork(false);
            return;
        }
        if (known?.staff) return void (mine === turn && seeDesk('Para crear tu PIN hace falta internet.'));
        const saved = enqueue({ code });
        if (mine !== turn) return;
        if (!saved) problem();
        else if (known) savedOffline(known.name);
        else seeDesk('No hay internet y no reconocemos esa tarjeta.');
    }
}

/* ---------- arranque ---------- */

const scanner = createScanner(onCard);
document.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // El Enter del lector no tiene que apretar el último botón tocado.
    if (event.key === 'Enter' || /^\d$/.test(event.key)) event.preventDefault();
    scanner.push(event.key, event.timeStamp);
}, true);
document.addEventListener('contextmenu', (event) => event.preventDefault());

const keepAwake = () => { if (!document.hidden) navigator.wakeLock?.request('screen').catch(() => {}); };
document.addEventListener('visibilitychange', keepAwake);
keepAwake();

window.addEventListener('online', sync);
window.addEventListener('offline', () => showNetwork(false));
setInterval(sync, 30_000);
idle();
if (api.prepareDemo) await api.prepareDemo();
sync();
export { onCard, sync };
