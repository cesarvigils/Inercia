/*
 * js/reserva.js — reserva.html, the page of one booking (/reserva?codigo=…).
 *
 * Shows the copy left by the booking page at once (js/last-booking.js) and
 * then what the server says (GET /api/reservations/mine, only the signed-in
 * customer's own). Asks again on coming back to the tab, so a transfer that
 * was approved meanwhile says so.
 */

import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../firebase-config.js';
import { formatDateLong, formatHour } from '../lib/time.js';
import { MAPS_URL, downloadIcs, googleCalendarUrl } from './booking-links.js';
import { forgetLastBooking, lastBooking } from './last-booking.js';
import { getJson } from './profile/api.js';

const $ = (id) => document.getElementById(id);
const WHATSAPP = 'https://api.whatsapp.com/send?phone=50493266075';

const code = (new URLSearchParams(window.location.search).get('codigo') || '').trim();
let booking = null;     // what's on screen
let request = 0;
let drawnRigs = '';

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
    const phone = raw.customer?.phoneNumber;
    const write = `Te escribimos por WhatsApp${phone ? ` al ${phone}` : ''}`;
    const ended = startOf(raw) + raw.duration * 3_600_000 <= Date.now();

    switch (raw.status) {
        case 'approved':
            if (ended) return ['ESTA SESIÓN YA PASÓ', 'Gracias por venir.'];
            return ['TU RESERVA ESTÁ CONFIRMADA', raw.isNew && method === 'paypal'
                ? `Recibimos tu pago. ${write} con la confirmación y el recibo.`
                : 'Te esperamos.'];
        case 'pending':
            if (ended) return ['ESTA SESIÓN YA PASÓ', 'La reserva no llegó a confirmarse.'];
            if (method === 'transferencia') return ['RECIBIMOS TU RESERVA', `Todavía no está confirmada: falta que revisemos tu comprobante. ${write} cuando esté aprobada.`];
            return ['RECIBIMOS TU RESERVA', `Todavía no está confirmada: falta que la aprobemos. ${write} cuando esté lista.`];
        case 'payment_pending':
            return ['FALTA TU PAGO', 'El pago con PayPal no se completó, así que esta reserva no está confirmada.'];
        case 'rejected':
            return ['NO PUDIMOS APROBAR TU RESERVA', 'Escribinos por WhatsApp y lo vemos con vos.'];
        case 'cancelled':
            return ['ESTA RESERVA ESTÁ CANCELADA', 'Esos simuladores ya quedaron libres para otra persona.'];
        default:
            return ['TU RESERVA', ''];
    }
}

const PAYMENTS = { transferencia: 'Transferencia', paypal: 'PayPal', efectivo: 'Efectivo, al llegar' };

function money(value) {
    return `L ${value.toLocaleString('es-HN', { maximumFractionDigits: 2 })}`;
}

function setText(id, text) {
    const node = $(id);
    if (node.textContent !== text) node.textContent = text;
}

/* Big text that only breaks between its pieces. */
function setPieces(id, ...pieces) {
    if ($(id).textContent === pieces.join(' ')) return;
    $(id).replaceChildren(...pieces.flatMap((text, index) => {
        const piece = document.createElement('b');
        // "p. m." goes smaller than the hour it belongs to.
        const [, main, half] = text.match(/^(.*?)( [ap]\. m\.)?$/);
        piece.textContent = main;
        if (half) piece.append(Object.assign(document.createElement('small'), { textContent: half }));
        return index ? [' ', piece] : [piece];
    }));
}

function drawRigs(rigs) {
    $('bookedRigs').replaceChildren(...rigs.map((rig) => {
        const premium = rig.type === 'premium';
        const item = document.createElement('li');
        const wheel = document.createElement('img');
        wheel.src = premium ? '/media/wheel-fanatec.svg' : '/media/wheel-g29.svg';
        wheel.alt = '';
        wheel.width = 92;
        wheel.height = 92;
        const name = document.createElement('strong');
        name.textContent = rig.name || rig.id;
        const type = document.createElement('span');
        type.textContent = premium ? 'Premium' : 'Standard';
        item.append(wheel, name, type);
        return item;
    }));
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
    // 'jueves 31' + 'de diciembre'; '2:00' + 'a 4:00 p. m.'
    const [day, month] = formatDateLong(booking.date).split(' de ');
    const [from, to] = [formatHour(booking.time), formatHour(until)];
    const sameHalf = from.slice(-5) === to.slice(-5);
    setPieces('bookedDate', day, `de ${month}`);
    setPieces('bookedTime', sameHalf ? from.slice(0, -6) : from, `a ${to}`);

    const rigs = Array.isArray(booking.rigs) ? booking.rigs : [];
    // Only when they change: redrawing would cut the wheels' turn short.
    const key = JSON.stringify(rigs.map(({ name, type }) => [name, type]));
    if (key !== drawnRigs) {
        drawnRigs = key;
        drawRigs(rigs);
    }

    const total = totalOf(booking);
    setText('bookedDuration', `${booking.duration} ${booking.duration === 1 ? 'hora' : 'horas'}`);
    setText('bookedPayment', total === 0 ? 'Sin costo' : PAYMENTS[methodOf(booking)] || '—');
    setText('bookedTotal', total === 0 ? 'GRATIS' : Number.isFinite(total) ? money(total) : '—');
    setText('bookedCode', booking.code);

    const open = ['approved', 'pending'].includes(booking.status);
    const now = Date.now();
    $('bookedGoogle').href = googleCalendarUrl(forCalendar());
    $('bookedMaps').href = MAPS_URL;
    $('bookedPlan').hidden = !open || startOf(booking) + booking.duration * 3_600_000 <= now;
    $('bookedChange').hidden = !open || startOf(booking) <= now;

    help(booking.status === 'rejected' ? whatsapp() : null);
    $('booked').dataset.status = booking.status;
    $('bookedDetails').hidden = false;
}

function forCalendar() {
    return { ...booking, rigs: (booking.rigs || []).map((rig) => rig.name || rig.id).join(', ') };
}

/* No booking to show: why, and what to do. */
function showNothing(title, lead, ...actions) {
    booking = null;
    $('bookedDetails').hidden = true;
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
            showNothing('NO ENCONTRAMOS ESA RESERVA', 'Puede ser de otra cuenta, o el enlace está incompleto.',
                button('Ver mis reservas', openAccount), link('Reservar', '/reservas'));
        }
    } catch (error) {
        if (mine !== request) return;
        console.warn('[RESERVA]', error.message);
        // With something on screen there's nothing to fix: it was just booked.
        if (booking) return;
        showNothing('NO PUDIMOS CARGAR TU RESERVA', 'Tu reserva sigue guardada. Revisá tu conexión y probá de nuevo.',
            button('Reintentar', () => {
                showNothing('TU RESERVA', 'Buscando tu reserva…');
                load(user);
            }));
    }
}

const saved = lastBooking(code);
if (saved) {
    show(saved);
    // The wheels turn once, like when they were picked.
    if (saved.isNew && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        document.querySelectorAll('.booked-rigs img').forEach((wheel) => {
            wheel.animate({ rotate: ['0deg', '360deg'] }, { duration: 900, easing: 'cubic-bezier(.3, 0, .2, 1)' });
        });
    }
}

onAuthStateChanged(auth, (user) => {
    if (!user) {
        request += 1;
        forgetLastBooking();
        showNothing('INICIÁ SESIÓN PARA VER TU RESERVA', 'Entrá con la cuenta con la que reservaste.', button('Iniciar sesión', openAccount));
        return;
    }
    // Someone else's copy, left in this tab.
    if (booking?.uid && booking.uid !== user.uid) {
        forgetLastBooking();
        showNothing('TU RESERVA', 'Buscando tu reserva…');
    } else if (!booking) showNothing('TU RESERVA', 'Buscando tu reserva…');
    load(user);
});

document.addEventListener('visibilitychange', () => {
    if (!document.hidden && auth.currentUser) load(auth.currentUser);
});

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
