/*
 * js/booking-check.js — the mark at the top of a booking's page
 * (js/reserva.js): a circle with a check and confetti around it, or a cross
 * when the booking didn't go ahead (no confetti once it's over). It plays once, for a booking just made or
 * just approved; the rest of the time it's drawn and still.
 */

const SVG = 'http://www.w3.org/2000/svg';
const COLORS = ['#ff8b00', '#ffb35c', '#fff', '#ff5e00'];
const EASE_OUT = 'cubic-bezier(.15, .8, .3, 1)';

function shape(name, attributes) {
    const node = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
}

/* One piece somewhere in each square of a grid, leaving the circle clear:
   scattered, but with no clumps. Always the same picture. */
function confetti() {
    let seed = 7;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const pieces = [];
    for (let cell = 0; cell < 60; cell += 1) {
        const x = 12 + ((cell % 12) + random()) * 28;
        const y = -4 + (Math.floor(cell / 12) + random()) * 33;
        const size = 3 + random() * 3;
        const turn = Math.round(random() * 180);
        if (Math.hypot(x - 180, y - 80) < 62) continue;
        const piece = shape('rect', { x: -size / 2, y: -size / 2, width: size, height: size * 1.6, fill: COLORS[cell % COLORS.length] });
        piece.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${turn}deg)`;
        pieces.push(piece);
    }
    return pieces;
}

export function drawMark(node, { good, party }, play) {
    const svg = shape('svg', { viewBox: '0 0 360 160' });
    const disc = shape('circle', { cx: 180, cy: 80, r: 50, class: good ? 'disc' : 'disc off' });
    const stroke = shape('path', { d: good ? 'M155 82L174 100L207 63' : 'M162 62L198 98M198 62L162 98', class: 'stroke' });
    const bits = party ? confetti() : [];
    svg.append(...bits, disc, stroke);
    node.replaceChildren(svg);
    if (!play || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    disc.animate({ transform: ['scale(0)', 'scale(1.08)', 'none'] }, { duration: 460, easing: EASE_OUT, fill: 'backwards' });
    const length = stroke.getTotalLength();
    stroke.style.strokeDasharray = `${length} ${length + 20}`;
    stroke.animate({ strokeDashoffset: [length + 10, 0] }, { duration: 420, delay: 300, easing: 'cubic-bezier(.5, 0, .2, 1)', fill: 'backwards' });
    bits.forEach((piece, index) => {
        const end = piece.style.transform;
        piece.animate({ transform: ['translate(180px, 80px) rotate(-200deg) scale(.2)', end] },
            { duration: 750 + (index % 5) * 110, delay: 380, easing: EASE_OUT, fill: 'backwards' });
    });
}
