/*
 * js/booking-links.js
 *
 * Enlaces de una reserva: "Agregar al calendario" (Google Calendar y un
 * archivo .ics para iPhone / Outlook) y "Cómo llegar" (Google Maps). Los usan
 * la página de una reserva (js/reserva.js) y MIS RESERVAS en el perfil.
 *
 * Honduras no tiene horario de verano: siempre UTC-6, así que las horas se
 * pasan a UTC sumando 6 horas.
 */

export const MAPS_URL = 'https://www.google.com/maps/search/?api=1&query=Simuladores+Inercia+Tegucigalpa+Honduras';

const PLACE = 'Simuladores Inercia, Tegucigalpa, Honduras';
const HONDURAS_OFFSET_HOURS = 6;

function utcStamp(date, time, addMinutes = 0) {
    const [y, m, d] = String(date).split('-').map(Number);
    const [hh, mm] = String(time || '00:00').split(':').map(Number);
    const at = new Date(Date.UTC(y, m - 1, d, hh + HONDURAS_OFFSET_HOURS, mm + addMinutes));
    return at.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function eventTimes({ date, time, duration }) {
    const minutes = Math.max(1, Number(duration) || 1) * 60;
    return { start: utcStamp(date, time), end: utcStamp(date, time, minutes) };
}

function details(booking) {
    return [
        booking.code ? `Reserva ${booking.code}` : null,
        booking.rigs || null,
        'Reservas y cambios: https://inerciahn.com/reservas'
    ].filter(Boolean).join('\n');
}

export function googleCalendarUrl(booking) {
    const { start, end } = eventTimes(booking);
    const params = new URLSearchParams({
        action: 'TEMPLATE',
        text: 'Simuladores Inercia',
        dates: `${start}/${end}`,
        details: details(booking),
        location: PLACE
    });
    return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function icsText(value) {
    return String(value).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, (c) => `\\${c}`);
}

export function icsContent(booking, stamp = new Date()) {
    const { start, end } = eventTimes(booking);
    const now = stamp.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    return [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Simuladores Inercia//Reservas//ES',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'BEGIN:VEVENT',
        `UID:${icsText(booking.code || `${booking.date}-${booking.time}`)}@inerciahn.com`,
        `DTSTAMP:${now}`,
        `DTSTART:${start}`,
        `DTEND:${end}`,
        'SUMMARY:Simuladores Inercia',
        `DESCRIPTION:${icsText(details(booking))}`,
        `LOCATION:${icsText(PLACE)}`,
        'BEGIN:VALARM',
        'TRIGGER:-PT2H',
        'ACTION:DISPLAY',
        'DESCRIPTION:Tu sesión en Simuladores Inercia',
        'END:VALARM',
        'END:VEVENT',
        'END:VCALENDAR',
        ''
    ].join('\r\n');
}

export function downloadIcs(booking) {
    const blob = new Blob([icsContent(booking)], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `reserva-inercia-${booking.code || booking.date}.ics`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/*
 * Fila de enlaces lista para insertar: Google Calendar, .ics y Maps.
 * booking: { date: 'YYYY-MM-DD', time: 'HH:MM', duration, code?, rigs? }
 */
export function bookingLinks(booking, { className = 'booking-links' } = {}) {
    const row = document.createElement('div');
    row.className = className;

    const google = document.createElement('a');
    google.href = googleCalendarUrl(booking);
    google.target = '_blank';
    google.rel = 'noopener noreferrer';
    google.textContent = 'Google Calendar';

    const ics = document.createElement('button');
    ics.type = 'button';
    ics.textContent = 'iPhone / Outlook (.ics)';
    ics.addEventListener('click', () => downloadIcs(booking));

    const maps = document.createElement('a');
    maps.href = MAPS_URL;
    maps.target = '_blank';
    maps.rel = 'noopener noreferrer';
    maps.textContent = 'Cómo llegar';

    const label = document.createElement('span');
    label.textContent = 'Agregar al calendario:';

    row.append(label, google, ics, maps);
    return row;
}
