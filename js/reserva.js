/*
 * js/reserva.js — reserva.html, the page of one booking (/reserva?codigo=…).
 *
 * Shows the copy left by the booking page at once (js/last-booking.js) and
 * then what the server says (GET /api/reservations/mine, only the signed-in
 * customer's own). Asks again on coming back to the tab, and every so often
 * while it waits for approval, so the page changes by itself once it's
 * approved. What moves is in js/booking-motion.js.
 */

import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../firebase-config.js';
import { formatDateLong, formatHour } from '../lib/time.js';
import { countdown, drawCountdown } from './booking-countdown.js';
import { keepLights, lightUp, riseIn, showCheck, startLights, steer, still, turnWheel } from './booking-motion.js';
import { drawStory, inviteUrl, shareStory } from './booking-story.js';
import { MAPS_URL, downloadIcs, googleCalendarUrl } from './booking-links.js';
import { forgetLastBooking, lastBooking } from './last-booking.js';
import { getJson } from './profile/api.js';

const $ = (id) => document.getElementById(id);
const WHATSAPP = 'https://api.whatsapp.com/send?phone=50493266075';

const code = (new URLSearchParams(window.location.search).get('codigo') || '').trim();
let booking = null;     // what's on screen
let request = 0;
let drawnRigs = '';
let storyKey = '';
let storyFile = null;

/* ---------- what it says ---------- */

const methodOf = (raw) => (typeof raw.payment === 'string' ? raw.payment : raw.payment?.method) || '';
const totalOf = (raw) => Number(raw.pricing?.total ?? raw.payment?.totalHNL);

/* Honduras is always UTC-6. */
function startOf(raw) {
    const [year, month, day] = raw.date.split('-').map(Number);
    const [hour, minute] = raw.time.split(':').map(Number);
    return Date.UTC(year, month - 1, day, hour + 6, minute);
}

function words(raw) {
    const method = methodOf(raw);
    // The number stays on one line: no break at its spaces or dashes.
    const phone = raw.customer?.phoneNumber?.replaceAll(' ', '\u00a0').replaceAll('-', '\u2060-\u2060');
    const write = `Te escribimos por WhatsApp${phone ? ` al ${phone}` : ''}`;
    const ended = startOf(raw) + raw.duration * 3_600_000 <= Date.now();

    switch (raw.status) {
        case 'approved':
            if (ended) return ['Esta sesión ya pasó', 'Gracias por venir.'];
            return ['Tu reserva está confirmada', raw.isNew && method === 'paypal'
                ? `Recibimos tu pago. ${write} con la confirmación y el recibo.`
                : 'Te esperamos.'];
        case 'pending':
            if (ended) return ['Esta sesión ya pasó', 'La reserva no llegó a confirmarse.'];
            if (method === 'transferencia') return ['Recibimos tu reserva', `Todavía no está confirmada: falta que revisemos tu comprobante. ${write} cuando esté aprobada.`];
            return ['Recibimos tu reserva', `Todavía no está confirmada: falta que la aprobemos. ${write} cuando esté lista.`];
        case 'payment_pending':
            return ['Falta tu pago', 'El pago con PayPal no se completó, así que esta reserva no está confirmada.'];
        case 'rejected':
            return ['No pudimos aprobar tu reserva', 'Escribinos por WhatsApp y lo vemos con vos.'];
        case 'cancelled':
            return ['Esta reserva está cancelada', 'Esos simuladores ya quedaron libres para otra persona.'];
        default:
            return ['Tu reserva', ''];
    }
}

const PAYMENTS = { transferencia: 'por transferencia', paypal: 'con PayPal', efectivo: 'en efectivo, al llegar' };

function paymentOf(raw) {
    const total = totalOf(raw);
    if (total === 0) return 'Sin costo';
    const amount = Number.isFinite(total) ? `L ${total.toLocaleString('es-HN', { maximumFractionDigits: 2 })}` : '';
    return `${amount} ${PAYMENTS[methodOf(raw)] || ''}`.trim() || '—';
}

const endOf = (raw) => startOf(raw) + raw.duration * 3_600_000;

/* Received, reviewed, confirmed: [name, 'done' | 'now' | 'next']. */
function stepsOf(raw) {
    const method = methodOf(raw);
    const free = totalOf(raw) === 0;
    if (raw.status === 'approved') {
        const middle = free ? 'Aprobada' : { paypal: 'Pagada', transferencia: 'Comprobante revisado' }[method] || 'Aprobada';
        return [['Recibida', 'done'], [middle, 'done'], ['Confirmada', 'done']];
    }
    if (raw.status === 'pending') return [['Recibida', 'done'], [method === 'transferencia' ? 'Revisando tu comprobante' : 'En revisión', 'now'], ['Confirmada', 'next']];
    return [];
}

function drawSteps(raw) {
    const steps = endOf(raw) > Date.now() ? stepsOf(raw) : [];
    const list = $('bookedSteps');
    list.hidden = !steps.length;
    list.dataset.at = raw.status;
    // Kept, not redrawn: the line grows to its new place.
    while (list.children.length < steps.length) list.append(document.createElement('li'));
    steps.forEach(([name, state], index) => {
        const item = list.children[index];
        if (item.textContent !== name) item.textContent = name;
        item.className = state;
        item.toggleAttribute('aria-current', state === 'now');
    });
}

function drawRigs(raw) {
    const rigs = raw.rigs || [];
    const key = JSON.stringify(rigs.map(({ name, type }) => [name, type]));
    if (key === drawnRigs) return;
    drawnRigs = key;
    $('bookedRigs').replaceChildren(...rigs.map((rig) => {
        const wheel = document.createElement('img');
        wheel.src = rig.type === 'premium' ? '/media/wheel-fanatec.svg' : '/media/wheel-g29.svg';
        wheel.alt = '';
        wheel.width = 44;
        wheel.height = 44;
        const item = document.createElement('li');
        item.append(wheel, rig.name || rig.id);
        return item;
    }));
}

function tick() {
    const node = $('bookedCountdown');
    const open = booking && (booking.status === 'approved' || (booking.status === 'pending' && startOf(booking) > Date.now()));
    const left = open ? countdown(startOf(booking), endOf(booking), Date.now()) : null;
    // The session just ended: the rest of the page changes too.
    if (!left && !node.hidden && booking) {
        node.hidden = true;
        show(booking);
        return;
    }
    node.hidden = !left;
    if (left) drawCountdown(node, left, !still.matches && !document.hidden);
}

const rigNames = (raw) => (raw.rigs || []).map((rig) => rig.name || rig.id);

function setText(id, text) {
    const node = $(id);
    if (node.textContent !== text) node.textContent = text;
}

/* Big text that only breaks between its pieces. */
function setPieces(id, ...pieces) {
    if ($(id).textContent === pieces.join(' ')) return;
    $(id).replaceChildren(...pieces.flatMap((text, index) => {
        const piece = document.createElement('span');
        // "p. m." keeps its two letters together.
        const [, main, half] = text.match(/^(.*?)( [ap]\. m\.)?$/);
        piece.textContent = main;
        if (half) piece.append(Object.assign(document.createElement('small'), { textContent: half }));
        return index ? [' ', piece] : [piece];
    }));
}

/* The kind of simulator that was booked; premium when there's one of each. */
function setPhoto(raw) {
    const premium = (raw.rigs || []).some((rig) => rig.type === 'premium');
    const kind = premium ? 'premium' : 'standard';
    const photo = $('bookedPhoto');
    if (photo.dataset.kind !== kind) {
        photo.dataset.kind = kind;
        photo.firstElementChild.src = `/media/rig-${kind}.webp`;
    }
    photo.hidden = false;
}

/* The message and the picture for friends. */
async function drawInvite(lines, hours, when) {
    $('bookedWhatsapp').href = inviteUrl({ when, hours });
    const photo = `/media/rig-${$('bookedPhoto').dataset.kind}.webp`;
    const key = [...lines, hours, photo].join();
    if (key === storyKey) return;
    storyKey = key;
    storyFile = null;
    $('bookedShare').disabled = true;
    try {
        const file = await drawStory($('bookedStory'), { lines, hours, photo });
        if (key !== storyKey) return;
        storyFile = file;
        $('bookedShare').disabled = false;
    } catch (error) {
        console.warn('[RESERVA]', error.message);
        storyKey = '';
    }
}

function show(raw) {
    const before = booking;
    // The words for "just paid" stay after the server's copy arrives.
    booking = { ...raw, isNew: Boolean(raw.isNew || before?.isNew), duration: Number(raw.duration) || 1 };

    const [title, lead] = words(booking);
    setText('bookedTitle', title);
    setText('bookedLead', booking.changeRequest?.status === 'pending'
        ? `${lead} Pediste un cambio y lo estamos revisando.`.trim()
        : lead);

    const minutes = Number(booking.time.slice(0, 2)) * 60 + Number(booking.time.slice(3)) + booking.duration * 60;
    const until = `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
    const [day, month] = formatDateLong(booking.date).split(' de ');
    const [from, to] = [formatHour(booking.time), formatHour(until)];
    const sameHalf = from.slice(-5) === to.slice(-5);
    const lines = [day[0].toUpperCase() + day.slice(1), `de ${month}`, `a ${from.startsWith('1:') ? 'la' : 'las'} ${from}`];
    const hours = `${sameHalf ? from.slice(0, -6) : from} a ${to}`;
    setPieces('bookedWhen', ...lines);
    $('bookedWhen').hidden = false;
    setPhoto(booking);

    setText('bookedTime', hours);
    drawRigs(booking);
    drawSteps(booking);
    setText('bookedPayment', paymentOf(booking));
    setText('bookedCode', booking.code);

    const open = ['approved', 'pending'].includes(booking.status);
    const now = Date.now();
    $('bookedGoogle').href = googleCalendarUrl(forCalendar());
    $('bookedMaps').href = MAPS_URL;
    const ahead = open && endOf(booking) > now;
    $('bookedPlan').hidden = !ahead;
    $('bookedInvite').hidden = !ahead;
    if (ahead) drawInvite(lines, hours, `${day} de ${month}`);
    $('bookedChange').hidden = !open || startOf(booking) <= now;

    help(booking.status === 'rejected' ? whatsapp() : null);
    $('booked').dataset.status = booking.status;
    $('bookedDetails').hidden = false;
    tick();

    // Approved while they were looking.
    if (before?.status === 'pending' && booking.status === 'approved' && before.code === booking.code) {
        lightUp();
        riseIn([$('bookedTitle')]);
        showCheck($('bookedPhoto'), 'Confirmada');
    }
}

function forCalendar() {
    return { ...booking, rigs: rigNames(booking).join(', ') };
}

/* No booking to show: why, and what to do. */
function showNothing(title, lead, ...actions) {
    booking = null;
    ['bookedDetails', 'bookedWhen', 'bookedPhoto', 'bookedInvite'].forEach((id) => { $(id).hidden = true; });
    delete $('booked').dataset.status;
    setText('bookedTitle', title);
    setText('bookedLead', lead);
    help(...actions);
}

function help(...actions) {
    const list = actions.filter(Boolean);
    $('bookedHelp').replaceChildren(...list);
    $('bookedHelp').hidden = !list.length;
}

function link(text, href) {
    const node = document.createElement('a');
    node.href = href;
    node.textContent = text;
    return node;
}

function button(text, onClick) {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = text;
    node.addEventListener('click', onClick);
    return node;
}

function whatsapp() {
    const node = link('Escribir por WhatsApp', `${WHATSAPP}&text=${encodeURIComponent(`Hola, tengo una consulta sobre mi reserva ${code}`)}`);
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
}

const openAccount = () => document.dispatchEvent(new CustomEvent('inercia:open-account', { detail: { section: 'reservations' } }));

/* ---------- where it comes from ---------- */

async function load(user) {
    const mine = ++request;
    try {
        const { reservations } = await getJson('/api/reservations/mine', { user });
        if (mine !== request) return;
        const found = reservations.find((item) => item.code === code);
        if (found?.date && found.time) show(found);
        else {
            showNothing('No encontramos esa reserva', 'Puede ser de otra cuenta, o el enlace está incompleto.',
                button('Ver mis reservas', openAccount), link('Reservar', '/reservas'));
        }
    } catch (error) {
        if (mine !== request) return;
        console.warn('[RESERVA]', error.message);
        // With something on screen there's nothing to fix: it was just booked.
        if (booking) return;
        showNothing('No pudimos cargar tu reserva', 'Tu reserva sigue guardada. Revisá tu conexión y probá de nuevo.',
            button('Reintentar', () => {
                showNothing('Tu reserva', 'Buscando tu reserva…');
                load(user);
            }));
    }
}

const saved = lastBooking(code);
if (saved) {
    show(saved);
    if (saved.isNew) {
        riseIn([...$('bookedWhen').children]);
        startLights($('bookedPhoto'), saved.status === 'approved' ? 'Confirmada' : 'Recibida').then(() => {
            lightUp();
            document.querySelectorAll('.booked-rigs img').forEach(turnWheel);
        });
    }
}

onAuthStateChanged(auth, (user) => {
    if (!user) {
        request += 1;
        forgetLastBooking();
        showNothing('Iniciá sesión para ver tu reserva', 'Entrá con la cuenta con la que reservaste.', button('Iniciar sesión', openAccount));
        return;
    }
    // Someone else's copy, left in this tab.
    if (booking?.uid && booking.uid !== user.uid) {
        forgetLastBooking();
        showNothing('Tu reserva', 'Buscando tu reserva…');
    } else if (!booking) showNothing('Tu reserva', 'Buscando tu reserva…');
    load(user);
});

const refresh = () => {
    if (!document.hidden && auth.currentUser) load(auth.currentUser);
};
document.addEventListener('visibilitychange', refresh);

// Waiting for approval: ask every 30 seconds, for half an hour at most.
let asks = 60;
window.setInterval(() => {
    if (booking?.status !== 'pending' || document.hidden || asks <= 0) return;
    asks -= 1;
    refresh();
}, 30_000);

window.setInterval(() => { if (booking) tick(); }, 1000);
keepLights();
steer($('bookedRigs'));

/* ---------- buttons ---------- */

$('bookedIcs').addEventListener('click', () => downloadIcs(forCalendar()));
$('bookedChange').addEventListener('click', openAccount);

$('bookedCopy').addEventListener('click', async () => {
    let done = false;
    try {
        await navigator.clipboard.writeText(booking.code);
        done = true;
    } catch {
        // No permission: select it, so it can be copied by hand.
        window.getSelection()?.selectAllChildren($('bookedCode'));
    }
    $('bookedCopy').textContent = done ? 'Copiado' : 'Seleccionado';
    window.setTimeout(() => { $('bookedCopy').textContent = 'Copiar'; }, 2000);
});

$('bookedRigs').addEventListener('click', (event) => {
    const wheel = event.target.closest('li')?.querySelector('img');
    if (wheel) turnWheel(wheel);
});

$('bookedShare').addEventListener('click', async () => {
    if (!storyFile) return;
    const done = await shareStory(storyFile);
    if (done !== 'saved') return;
    $('bookedShare').textContent = 'Imagen guardada';
    window.setTimeout(() => { $('bookedShare').textContent = 'Compartir imagen'; }, 2500);
});
