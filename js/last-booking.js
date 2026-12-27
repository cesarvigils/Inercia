/*
 * js/last-booking.js — from the booking page to the booking's own page
 * (/reserva, js/reserva.js).
 *
 * The booking travels in the address by its code; a copy stays in this tab so
 * the page shows at once, before the server answers. The copy has the same
 * shape as GET /api/reservations/mine and is only a head start: the server's
 * always replaces it.
 */

const KEY = 'inercia:lastBooking';

export const bookingUrl = (code) => `/reserva?codigo=${encodeURIComponent(code)}`;

export function openBooking(booking) {
    try {
        window.sessionStorage.setItem(KEY, JSON.stringify({ ...booking, isNew: true }));
    } catch {
        // No storage (private window): the page asks the server.
    }
    window.location.assign(bookingUrl(booking.code || ''));
}

/* The copy, if it's that booking. isNew is true only the first time. */
export function lastBooking(code) {
    try {
        const booking = JSON.parse(window.sessionStorage.getItem(KEY));
        if (!code || booking?.code !== code) return null;
        window.sessionStorage.setItem(KEY, JSON.stringify({ ...booking, isNew: false }));
        return booking;
    } catch {
        return null;
    }
}

export function forgetLastBooking() {
    try {
        window.sessionStorage.removeItem(KEY);
    } catch {
        // Nothing was stored.
    }
}
