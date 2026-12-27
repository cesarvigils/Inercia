/*
 * js/reserva.js — reserva.html, the page of one booking (/reserva?codigo=…).
 *
 * Shows the copy left by the booking page at once (js/last-booking.js) and
 * then what the server says (GET /api/reservations/mine, only the signed-in
 * customer's own). Asks again on coming back to the tab, and every so often
 * while it waits for approval, so the page changes by itself once it's
 * approved. The mark at the top is js/booking-check.js.
 */

import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../firebase-config.js';
import { formatDateLong, formatHour } from '../lib/time.js';
import { drawMark } from './booking-check.js';
import { MAPS_URL, downloadIcs, googleCalendarUrl } from './booking-links.js';
import { forgetLastBooking, lastBooking } from './last-booking.js';
import { getJson } from './profile/api.js';

const $ = (id) => document.getElementById(id);
const WHATSAPP = 'https://api.whatsapp.com/send?phone=50493266075';

const code = (new URLSearchParams(window.location.search).get('codigo') || '').trim();
let booking = null;     // what's on screen
let request = 0;
let drawnActions = '';
let drawnMark = '';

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
            return ['¡Reserva confirmada!', raw.isNew && method === 'paypal'
                ? `Recibimos tu pago. ${write} con la confirmación y el recibo.`
                : 'Ya está todo listo. Te esperamos.'];
        case 'pending':
            if (ended) return ['Esta sesión ya pasó', 'La reserva no llegó a confirmarse.'];
            if (method === 'transferencia') return ['¡Reserva recibida!', `Falta que revisemos tu comprobante. ${write} cuando esté confirmada.`];
            return ['¡Reserva recibida!', `Falta que la aprobemos. ${write} cuando esté confirmada.`];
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

const PAYMENTS = { transferencia: 'Transferencia', paypal: 'PayPal', efectivo: 'Efectivo, al llegar' };
const endOf = (raw) => startOf(raw) + raw.duration * 3_600_000;

const rigNames = (raw) => (raw.rigs || []).map((rig) => rig.name || rig.id);

function setText(id, text) {
    const node = $(id);
    if (node.textContent !== text) node.textContent = text;
}

/* The iPhone's or Mac's own calendar; Google's everywhere else. */
function calendar() {
    if (/iPhone|iPad|Macintosh/.test(window.navigator.userAgent)) return button('Agregar al calendario', () => downloadIcs(forCalendar()));
    return outside(link('Agregar al calendario', googleCalendarUrl(forCalendar())));
}

function outside(node) {
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
}

/* The first one is the main one. */
function setActions(...list) {
    $('bookedActions').replaceChildren(...list);
    drawnActions = '';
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
    const [from, to] = [formatHour(booking.time), formatHour(until)];
    const date = formatDateLong(booking.date);
    const total = totalOf(booking);
    setText('bookedDate', date[0].toUpperCase() + date.slice(1));
    setText('bookedTime', `${from.slice(-5) === to.slice(-5) ? from.slice(0, -6) : from} a ${to}`);
    setText('bookedRigs', new Intl.ListFormat('es').format(rigNames(booking)) || '—');
    setText('bookedPayment', total === 0 ? 'Sin costo' : PAYMENTS[methodOf(booking)] || '—');
    setText('bookedTotal', total === 0 ? 'Gratis' : Number.isFinite(total) ? `L ${total.toLocaleString('es-HN', { minimumFractionDigits: Number.isInteger(total) ? 0 : 2, maximumFractionDigits: 2 })}` : '—');
    setText('bookedCode', booking.code);

    const ahead = ['approved', 'pending'].includes(booking.status) && endOf(booking) > Date.now();
    $('bookedMaps').href = MAPS_URL;
    $('bookedMaps').hidden = !ahead;

    // Only when they change, so a button in use isn't swapped for another.
    const actions = [ahead, booking.status, booking.date, booking.time, booking.duration].join();
    if (actions !== drawnActions) {
        if (ahead) setActions(calendar(), button('Ver mis reservas', openAccount));
        else if (booking.status === 'rejected') setActions(whatsapp(), link('Hacer otra reserva', '/reservas'));
        else setActions(link('Hacer otra reserva', '/reservas'), button('Ver mis reservas', openAccount));
        drawnActions = actions;
    }

    // It plays for a booking just made, and when it's approved while they look.
    const good = ahead || booking.status === 'approved';
    const mark = [good, ahead, booking.status].join();
    if (mark !== drawnMark) {
        drawMark($('bookedMark'), { good, party: ahead }, before ? before.status === 'pending' && booking.status === 'approved' : Boolean(raw.isNew));
        drawnMark = mark;
    }

    $('booked').dataset.status = booking.status;
    $('bookedMark').hidden = false;
    $('bookedDetails').hidden = false;
}

function forCalendar() {
    return { ...booking, rigs: rigNames(booking).join(', ') };
}

/* No booking to show: why, and what to do. */
function showNothing(title, lead, ...actions) {
    booking = null;
    ['bookedDetails', 'bookedMark', 'bookedMaps'].forEach((id) => { $(id).hidden = true; });
    delete $('booked').dataset.status;
    setText('bookedTitle', title);
    setText('bookedLead', lead);
    setActions(...actions);
    drawnMark = '';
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
    return outside(link('Escribir por WhatsApp', `${WHATSAPP}&text=${encodeURIComponent(`Hola, tengo una consulta sobre mi reserva ${code}`)}`));
}

const openAccount = () => document.dispatchEvent(new CustomEvent('inercia:open-account', { detail: { section: 'reservations' } }));

/* ---------- where it comes from ---------- */

async function load(user) {
    const mine = ++request;
    try {
        const { reservations } = await getJson('/api/reservations/mine', { user });
        if (mine !== request) return;
        const found = reservations.find((item) => item.code === code);
        // The copy is out of date: a reload mustn't start from it.
        if (found?.status !== saved?.status) forgetLastBooking();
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
if (saved) show(saved);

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

/* ---------- buttons ---------- */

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
