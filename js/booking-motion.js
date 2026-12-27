/*
 * js/booking-motion.js — what moves on the page of one booking
 * (js/reserva.js): light running down the lines of the background, the start
 * lights and the check over the photo, and the wheels that steer. With reduced motion none
 * of it runs and the page looks the same, still.
 */

export const still = window.matchMedia('(prefers-reduced-motion: reduce)');

/* ---------- light on the background lines ---------- */

// Same lines as public/media/wall-lines.svg, which repeats every 420 x 640
// from the middle of the page: where each one is and which way it bends.
const TILE = { width: 420, height: 640 };
const LINES = [[35, -24], [105, -24], [175, -24], [245, 24], [315, 24], [385, 24]];
const SVG = 'http://www.w3.org/2000/svg';

function linePath(x, bend, height) {
    let path = `M${x} 0`;
    for (let y = 0; y < height; y += TILE.height) path += `V${y + 130}L${x + bend} ${y + 220}V${y + 450}L${x} ${y + 540}V${y + TILE.height}`;
    return path;
}

function lines() {
    const width = document.documentElement.clientWidth;
    const first = (width - TILE.width) / 2;
    const all = [];
    for (let tile = -Math.ceil(first / TILE.width); tile * TILE.width + first < width; tile += 1) {
        for (const [x, bend] of LINES) {
            const at = first + tile * TILE.width + x;
            if (at > -10 && at < width + 10) all.push([at, bend]);
        }
    }
    return all;
}

/* One stretch of light, down one line. */
function run(layer, [x, bend], { length, color, duration, delay = 0, height }) {
    const light = document.createElementNS(SVG, 'path');
    light.setAttribute('d', linePath(x, bend, height));
    light.setAttribute('stroke', color);
    layer.append(light);
    const total = light.getTotalLength();
    light.style.strokeDasharray = `${length} ${total + length}`;
    light.animate({ strokeDashoffset: [length, -total] }, { duration, delay, fill: 'both', easing: delay || length > 200 ? 'cubic-bezier(.4, 0, .7, 1)' : 'linear' })
        .finished.then(() => light.remove(), () => light.remove());
}

let layer = null;

function lightLayer() {
    if (!layer) {
        layer = document.createElementNS(SVG, 'svg');
        layer.setAttribute('class', 'booked-lights');
        layer.setAttribute('aria-hidden', 'true');
        document.body.prepend(layer);
    }
    return layer;
}

/* Every line at once, from the middle to the sides. */
export function lightUp() {
    if (still.matches) return;
    const middle = document.documentElement.clientWidth / 2;
    const height = window.scrollY + window.innerHeight;
    for (const line of lines()) {
        run(lightLayer(), line, { length: 340, color: '#ff8b00', duration: 1100, delay: Math.abs(line[0] - middle) * 0.7, height });
    }
}

/* Now and then, a short dim one. */
export function keepLights() {
    window.setInterval(() => {
        if (still.matches || document.hidden || lightLayer().childElementCount > 2) return;
        const all = lines();
        const height = document.documentElement.scrollHeight;
        run(lightLayer(), all[Math.floor(Math.random() * all.length)], { length: 90, color: '#9a5400', duration: height * 3.2, height });
    }, 1900);
}

/* ---------- start lights ---------- */

const wait = (ms) => new Promise((resolve) => { window.setTimeout(resolve, ms); });

function cover(photo) {
    photo.querySelector('.booked-start')?.remove();
    const panel = document.createElement('div');
    panel.className = 'booked-start';
    panel.setAttribute('aria-hidden', 'true');
    photo.append(panel);
    return panel;
}

/* A check drawn in one stroke, with its word, and the photo opens. */
async function check(panel, word) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 120 92');
    const stroke = document.createElementNS(SVG, 'path');
    stroke.setAttribute('d', 'M8 46L44 80L112 10');
    svg.append(stroke);
    const text = document.createElement('p');
    text.textContent = word;
    panel.replaceChildren(svg, text);
    const length = stroke.getTotalLength();
    stroke.style.strokeDasharray = `${length} ${length + 20}`;
    text.animate({ transform: ['translateY(105%)', 'none'], clipPath: ['inset(0 0 105% 0)', 'inset(-10% -5% -20% -5%)'] },
        { duration: 420, delay: 300, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'backwards' });
    // Down slowly, then up fast, like a pen.
    await stroke.animate([
        { strokeDashoffset: length + 10, easing: 'ease-in' },
        { strokeDashoffset: length * 0.66, offset: 0.42, easing: 'cubic-bezier(.3, 0, .1, 1)' },
        { strokeDashoffset: 0 }
    ], { duration: 560, fill: 'both' }).finished;
    await wait(750);
    // It opens along a bent line, like the ones on the wall.
    await panel.animate({
        clipPath: [
            'polygon(-20% 0, 100% 0, 100% 100%, -20% 100%, -20% 70%, -8% 45%)',
            'polygon(110% 0, 110% 0, 110% 100%, 110% 100%, 110% 70%, 122% 45%)'
        ]
    }, { duration: 650, easing: 'cubic-bezier(.6, 0, .2, 1)', fill: 'forwards' }).finished;
    panel.remove();
}

/* Just booked: five lights on, one by one, all off, and the check. */
export async function startLights(photo, word) {
    if (still.matches) return;
    const panel = cover(photo);
    panel.append(...Array.from({ length: 5 }, () => document.createElement('i')));
    await wait(200);
    for (const light of [...panel.children]) {
        light.className = 'on';
        await wait(160);
    }
    await wait(280);
    // Approved in the middle of it: that one has its own check.
    if (panel.isConnected) await check(panel, word);
}

export async function showCheck(photo, word) {
    if (!still.matches) await check(cover(photo), word);
}

/* ---------- text and wheels ---------- */

/* Each piece comes up from under its own line. */
export function riseIn(pieces) {
    if (still.matches) return;
    pieces.forEach((piece, index) => {
        piece.animate({ transform: ['translateY(105%)', 'none'], clipPath: ['inset(0 0 105% 0)', 'inset(-10% -5% -20% -5%)'] },
            { duration: 620, delay: index * 90, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'backwards' });
    });
}

export function turnWheel(wheel) {
    if (still.matches) return;
    wheel.animate({ rotate: ['0deg', '-38deg', '30deg', '360deg'], offset: [0, 0.2, 0.42, 1] }, { duration: 1300, easing: 'ease-in-out' });
}

/* With a mouse, the wheels follow it like someone's driving. */
export function steer(list) {
    if (!window.matchMedia('(hover: hover)').matches) return;
    window.addEventListener('pointermove', (event) => {
        if (still.matches || event.pointerType !== 'mouse') return;
        list.style.setProperty('--steer', `${Math.round((event.clientX / window.innerWidth - 0.5) * 150)}deg`);
    }, { passive: true });
}
