/*
 * js/booking-countdown.js — how long until a booking starts, or how much of it
 * is left, ticking every second (js/reserva.js).
 */

const pad = (value) => String(value).padStart(2, '0');

/* { label, clock } for a moment, or null when it's over. */
export function countdown(start, end, now) {
    if (now >= end) return null;
    const running = now >= start;
    const seconds = Math.ceil(((running ? end : start) - now) / 1000);
    const days = Math.floor(seconds / 86_400);
    const clock = `${Math.floor(seconds / 3600) % 24}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}`;
    return {
        label: running ? 'Estás en pista. Te quedan' : days === 1 ? 'Falta' : 'Faltan',
        clock: days ? `${days} ${days === 1 ? 'día' : 'días'} ${clock.padStart(8, '0')}` : clock
    };
}

/* Draws it in `node` ([label, clock]) and only touches the digits that change. */
export function drawCountdown(node, { label, clock }, animate) {
    const [labelNode, clockNode] = node.children;
    if (labelNode.textContent !== label) labelNode.textContent = label;
    if (clockNode.childElementCount !== clock.length) {
        clockNode.replaceChildren(...[...clock].map((letter) => {
            const cell = document.createElement('i');
            cell.textContent = letter;
            if (/\d/.test(letter)) cell.className = 'digit';
            return cell;
        }));
        return;
    }
    [...clock].forEach((letter, index) => {
        const cell = clockNode.children[index];
        if (cell.textContent === letter) return;
        cell.textContent = letter;
        cell.className = /\d/.test(letter) ? 'digit' : '';
        if (animate) cell.animate({ transform: ['translateY(-45%)', 'none'], clipPath: ['inset(45% 0 0 0)', 'inset(0)'] }, { duration: 220, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    });
}
