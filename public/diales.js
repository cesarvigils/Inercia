/* Cinco propuestas de dial para la hora (solo en la rama demo). */
const DAYS = { week: { open: 14, close: 21, busy: [16] }, end: { open: 12, close: 21, busy: [13, 18] } };
const NS = 'http://www.w3.org/2000/svg';
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

const s = { day: DAYS.week, dur: 2, h: 18 };
const move = { p: 14, v: 0, d: 0, dv: 0, held: null };

const free = (h) => h >= s.day.open && h + s.dur <= s.day.close && !s.day.busy.some((b) => b < h + s.dur && b + 1 > h);
const starts = () => Array.from({ length: s.day.close - s.day.open }, (_, i) => s.day.open + i).filter(free);
const nearest = (h) => starts().reduce((best, x) => (best === null || Math.abs(x - h) < Math.abs(best - h) ? x : best), null);
const hours = () => Array.from({ length: s.day.close - s.day.open + 1 }, (_, i) => s.day.open + i);
const say = (h) => `${h % 12 || 12}:00 PM`;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const spot = (deg, r, cx = 0, cy = 0) => [cx + r * Math.sin(deg * Math.PI / 180), cy - r * Math.cos(deg * Math.PI / 180)];

function make(tag, attrs, parent, text) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    parent?.append(node);
    return node;
}
function arc(from, to, r, cx = 0, cy = 0) {
    if (to - from < 0.05) return '';
    const [x1, y1] = spot(from, r, cx, cy);
    const [x2, y2] = spot(to, r, cx, cy);
    return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}
const ring = (parent, d, color, width, extra = {}) => make('path', { d, stroke: color, 'stroke-width': width, fill: 'none', ...extra }, parent);
const hatch = (id) => `<defs><pattern id="${id}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#1c1c1c"/><rect width="2.4" height="6" fill="#4a4a4a"/></pattern></defs>`;
const spread = (half) => ({
    angle: (h) => -half + 2 * half * (h - s.day.open) / (s.day.close - s.day.open),
    hour: (deg) => s.day.open + (deg + half) / (2 * half) * (s.day.close - s.day.open)
});

function readout(svg, y, size = 46) {
    const big = make('text', { x: 0, y, 'font-size': size, class: 'hot' }, svg);
    const small = make('text', { x: 0, y: y + size * 0.6 + 6, 'font-size': 17, class: 'small' }, svg);
    return () => {
        big.textContent = s.h === null ? '--:--' : say(s.h);
        small.textContent = s.h === null ? 'NO CABE ESE DÍA' : `HASTA ${say(s.h + s.dur)}`;
    };
}

const DIALS = [
    {
        name: 'TACÓMETRO',
        text: 'La aguja barre hasta tu hora como las revoluciones. El tramo naranja es lo que vas a correr.',
        ...spread(130),
        build(svg) {
            const track = make('g', {}, svg);
            const session = ring(svg, '', '#ff8b00', 14);
            const marks = make('g', {}, svg);
            const needle = make('g', {}, svg);
            make('path', { d: 'M-4 14L-1.2 -98L1.2 -98L4 14Z', fill: '#ff3b1f' }, needle);
            make('circle', { r: 13, fill: '#1d1d1d', stroke: '#ff8b00', 'stroke-width': 3 }, svg);
            const text = readout(svg, 78, 34);
            return {
                layout: () => {
                    track.replaceChildren(); marks.replaceChildren();
                    ring(track, arc(-130, 130, 122), '#262626', 14);
                    s.day.busy.forEach((b) => ring(track, arc(this.angle(b), this.angle(b + 1), 122), 'url(#h0)', 14));
                    for (let h = s.day.open; h <= s.day.close; h += 0.25) {
                        const whole = Number.isInteger(h);
                        const [x1, y1] = spot(this.angle(h), 112);
                        const [x2, y2] = spot(this.angle(h), whole ? 98 : 106);
                        make('line', { x1, y1, x2, y2, stroke: whole ? '#eee' : '#555', 'stroke-width': whole ? 3 : 1.5 }, marks);
                    }
                    hours().forEach((h) => { const [x, y] = spot(this.angle(h), 82); make('text', { x, y, 'font-size': 23, class: free(h) ? '' : 'off' }, marks, h % 12 || 12); });
                    text();
                },
                draw: (p, d) => {
                    session.setAttribute('d', arc(this.angle(p), this.angle(p + d), 122));
                    needle.setAttribute('transform', `rotate(${this.angle(p)})`);
                }
            };
        }
    },
    {
        name: 'ARCO',
        text: 'Un reloj de verdad: tu reserva es un arco que arrastrás alrededor. Más horas, arco más largo.',
        angle: (h) => h * 30 - 360,
        hour: (deg) => { const h = 12 + ((deg + 360) % 360) / 30; return h > 22.5 ? h - 12 : h; },
        build(svg) {
            const track = make('g', {}, svg);
            const glow = ring(svg, '', '#ff8b00', 44, { 'stroke-linecap': 'round', opacity: 0.16 });
            const session = ring(svg, '', '#ff8b00', 30, { 'stroke-linecap': 'round' });
            const marks = make('g', {}, svg);
            const grip = make('circle', { r: 11, fill: '#111', stroke: '#fff', 'stroke-width': 3 }, svg);
            const text = readout(svg, -8, 44);
            return {
                layout: () => {
                    track.replaceChildren(); marks.replaceChildren();
                    ring(track, arc(0, 359.9, 118), '#151515', 30);
                    ring(track, arc(this.angle(s.day.open), this.angle(s.day.close), 118), '#2a2a2a', 30);
                    s.day.busy.forEach((b) => ring(track, arc(this.angle(b), this.angle(b + 1), 118), 'url(#h1)', 30));
                    for (let h = 1; h <= 12; h += 1) {
                        const at = h === 12 ? 12 : h + 12;
                        const [x, y] = spot(h * 30, 84);
                        make('text', { x, y, 'font-size': 21, class: free(at) ? '' : 'off' }, marks, h);
                    }
                    text();
                },
                draw: (p, d) => {
                    const path = arc(this.angle(p), this.angle(p + Math.max(0.05, d)), 118);
                    session.setAttribute('d', path); glow.setAttribute('d', path);
                    const [cx, cy] = spot(this.angle(p), 118);
                    grip.setAttribute('cx', cx); grip.setAttribute('cy', cy);
                }
            };
        }
    },
    {
        name: 'VOLANTE',
        text: 'Girás el volante y las luces de cambio se encienden hasta tu hora. El más Inercia de todos.',
        ...spread(115),
        build(svg) {
            const lights = make('g', {}, svg);
            const marks = make('g', {}, svg);
            const wheel = make('g', {}, svg);
            make('image', { href: '/media/wheel-g29.svg', x: -82, y: -82, width: 164, height: 164 }, wheel);
            make('path', { d: 'M-8 -86L8 -86L0 -99Z', fill: '#ff8b00' }, wheel);
            const text = readout(svg, 108, 34);
            return {
                layout: () => {
                    lights.replaceChildren(); marks.replaceChildren();
                    for (let h = s.day.open + 0.125; h < s.day.close; h += 0.25) {
                        const [cx, cy] = spot(this.angle(h), 109);
                        const dot = make('circle', { cx, cy, r: 3.2 }, lights);
                        dot.hour = h;
                    }
                    hours().forEach((h) => { const [x, y] = spot(this.angle(h), 131); make('text', { x, y, 'font-size': 24, class: free(h) ? '' : 'off' }, marks, h % 12 || 12); });
                    text();
                },
                draw: (p, d) => {
                    wheel.setAttribute('transform', `rotate(${this.angle(p)})`);
                    for (const dot of lights.children) {
                        const h = dot.hour;
                        const busy = s.day.busy.some((b) => h > b && h < b + 1);
                        dot.setAttribute('fill', h > p && h < p + d ? '#ff8b00' : h <= p && !busy ? '#5f8f3a' : busy ? '#7a1f14' : '#2c2c2c');
                    }
                }
            };
        }
    },
    {
        name: 'PERILLA',
        text: 'Como las perillas de un volante Fanatec: girás la perilla y un anillo de luces marca tu turno.',
        ...spread(135),
        build(svg) {
            const leds = make('g', {}, svg);
            const marks = make('g', {}, svg);
            const knob = make('g', {}, svg);
            make('circle', { r: 86, fill: '#1b1b1b', stroke: '#3a3a3a', 'stroke-width': 10, 'stroke-dasharray': '5 4' }, knob);
            make('circle', { r: 79, fill: '#141414', stroke: '#303030', 'stroke-width': 2 }, knob);
            make('rect', { x: -3.5, y: -78, width: 7, height: 17, rx: 3, fill: '#ff8b00' }, knob);
            const text = readout(svg, -4, 40);
            return {
                layout: () => {
                    leds.replaceChildren(); marks.replaceChildren();
                    for (let h = s.day.open; h < s.day.close; h += 0.5) {
                        const led = ring(leds, arc(this.angle(h) + 1.4, this.angle(h + 0.5) - 1.4, 106), '#2b2b2b', 10);
                        led.hour = h + 0.25;
                    }
                    hours().forEach((h) => { const [x, y] = spot(this.angle(h), 131); make('text', { x, y, 'font-size': 23, class: free(h) ? '' : 'off' }, marks, h % 12 || 12); });
                    text();
                },
                draw: (p, d) => {
                    knob.setAttribute('transform', `rotate(${this.angle(p)})`);
                    for (const led of leds.children) {
                        const h = led.hour;
                        const lit = clamp(Math.min(h - p, p + d - h) * 4 + 0.5, 0, 1);
                        const busy = s.day.busy.some((b) => h > b && h < b + 1);
                        led.setAttribute('stroke', lit > 0.5 ? '#ff8b00' : busy ? '#7a1f14' : '#2f2f2f');
                    }
                }
            };
        }
    },
    {
        name: 'HORIZONTE',
        text: 'Medio dial grande: las horas pasan por arriba y la tuya queda al centro. Ocupa menos alto en el teléfono.',
        step: 23,
        box: '-150 -96 300 200',
        build(svg) {
            const cy = 190;
            const r = 218;
            ring(svg, arc(-60, 60, r + 12, 0, cy), '#1d1d1d', 58);
            const taken = make('g', {}, svg);
            const session = ring(svg, '', '#ff8b00', 8);
            const marks = make('g', {}, svg);
            make('path', { d: 'M-9 -89L9 -89L0 -76Z', fill: '#ff8b00' }, svg);
            const text = readout(svg, 44, 50);
            return {
                layout: () => {
                    marks.replaceChildren(); taken.replaceChildren();
                    hours().forEach((h) => {
                        const label = make('text', { 'font-size': 32, class: free(h) ? '' : 'off', 'data-h': h }, marks, h % 12 || 12);
                        label.hour = h;
                    });
                    s.day.busy.forEach((b) => { ring(taken, '', 'url(#h4)', 58).hour = b; });
                    text();
                },
                draw: (p, d) => {
                    for (const label of marks.children) {
                        const deg = (label.hour - p) * this.step;
                        const near = Math.max(0, 1 - Math.abs(label.hour - p));
                        const [x, y] = spot(deg, r + 12, 0, cy);
                        label.setAttribute('transform', `translate(${x} ${y}) rotate(${deg}) scale(${1 + near * 0.35})`);
                        label.setAttribute('opacity', clamp(1.7 - Math.abs(deg) / 34, 0, 1));
                    }
                    for (const band of taken.children) {
                        const from = clamp((band.hour - p) * this.step, -60, 60);
                        band.setAttribute('d', arc(from, clamp((band.hour + 1 - p) * this.step, -60, 60), r + 12, 0, cy));
                    }
                    session.setAttribute('d', arc(0, Math.min(60, d * this.step), r - 24, 0, cy));
                }
            };
        }
    }
];

const views = DIALS.map((dial, i) => {
    const card = document.createElement('article');
    card.innerHTML = `<h2><em>${i + 1}.</em> ${dial.name}</h2><p>${dial.text}</p>`;
    const svg = make('svg', { viewBox: dial.box || '-150 -150 300 300', tabindex: 0, role: 'slider', 'aria-label': `Hora, dial ${dial.name.toLowerCase()}` }, card);
    svg.innerHTML = hatch(`h${i}`);
    const view = dial.build(svg);
    document.getElementById('dials').append(card);

    let last = 0;
    let moved = 0;
    const degrees = (event) => {
        const area = svg.getBoundingClientRect();
        return Math.atan2(event.clientX - area.left - area.width / 2, area.top + area.height / 2 - event.clientY) * 180 / Math.PI;
    };
    const follow = (event) => {
        if (dial.step) {
            // Este se arrastra: las horas van con el dedo.
            const change = (event.clientX - last) * 300 / svg.getBoundingClientRect().width;
            moved += Math.abs(change);
            last = event.clientX;
            move.held -= change / (230 * Math.PI / 180) / dial.step;
        } else move.held = dial.hour(degrees(event));
        move.held = clamp(move.held, s.day.open, Math.max(s.day.open, s.day.close - s.dur));
        choose(nearest(move.held));
    };
    svg.addEventListener('pointerdown', (event) => {
        if (!starts().length) return;
        svg.setPointerCapture(event.pointerId);
        svg.classList.add('held');
        last = event.clientX;
        moved = 0;
        move.held = move.p;
        follow(event);
    });
    svg.addEventListener('pointermove', (event) => { if (svg.classList.contains('held')) follow(event); });
    const release = (event) => {
        if (!svg.classList.contains('held')) return;
        svg.classList.remove('held');
        move.held = null;
        if (dial.step && moved < 5 && event.type === 'pointerup') {
            const label = document.elementFromPoint(event.clientX, event.clientY)?.dataset?.h;
            if (label) choose(nearest(Number(label)));
        }
        wake();
    };
    svg.addEventListener('pointerup', release);
    svg.addEventListener('pointercancel', release);
    svg.addEventListener('keydown', (event) => {
        const way = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
        if (!way) return;
        event.preventDefault();
        const list = starts();
        choose(list[clamp(list.indexOf(s.h) + way, 0, list.length - 1)] ?? null);
    });
    return { ...view, svg };
});

function layout() {
    views.forEach((view) => {
        view.layout();
        view.svg.setAttribute('aria-valuemin', s.day.open);
        view.svg.setAttribute('aria-valuemax', s.day.close);
        view.svg.setAttribute('aria-valuenow', s.h ?? s.day.open);
        view.svg.setAttribute('aria-valuetext', s.h === null ? 'No cabe' : `${say(s.h)} a ${say(s.h + s.dur)}`);
    });
}
function choose(h) {
    if (h !== s.h) { s.h = h; layout(); }
    wake();
}

let running = false;
let before = 0;
function frame(now) {
    const dt = clamp((now - before) / 1000, 0.001, 0.032);
    before = now;
    const goal = move.held ?? s.h ?? s.day.open;
    const length = s.h === null ? 0 : s.dur;
    const k = move.held === null ? 150 : 900;
    const c = move.held === null ? 19 : 60;
    for (let i = 0; i < 6; i += 1) {
        move.v += (k * (goal - move.p) - c * move.v) * dt / 6;
        move.p += move.v * dt / 6;
        move.dv += (190 * (length - move.d) - 22 * move.dv) * dt / 6;
        move.d += move.dv * dt / 6;
    }
    const done = move.held === null && Math.abs(goal - move.p) + Math.abs(move.v) + Math.abs(length - move.d) + Math.abs(move.dv) < 0.004;
    if (done || still) { move.p = goal; move.d = length; move.v = move.dv = 0; }
    views.forEach((view) => view.draw(move.p, move.d));
    running = !(done || still);
    if (running) requestAnimationFrame(frame);
}
function wake() {
    if (running) return;
    running = true;
    before = performance.now();
    requestAnimationFrame(frame);
}

document.getElementById('duration').addEventListener('input', (event) => {
    s.dur = Number(event.target.value);
    document.getElementById('hours').textContent = `${s.dur} ${s.dur === 1 ? 'HORA' : 'HORAS'}`;
    s.h = nearest(s.h ?? s.day.close);
    layout();
    wake();
});
document.querySelector('.days').addEventListener('click', (event) => {
    const day = event.target.dataset.day;
    if (!day) return;
    document.querySelectorAll('.days button').forEach((button) => button.setAttribute('aria-pressed', button === event.target));
    s.day = DAYS[day];
    move.p = s.day.open;
    move.d = 0;
    s.h = nearest(s.h ?? 18);
    layout();
    wake();
});

layout();
wake();
