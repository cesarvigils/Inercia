/*
 * js/tacho.js — the start time as a rev counter (#clockFace in reservas.html).
 *
 * js/reservas.js says what to show (showHours) and is told what the customer
 * picks. Every hour is a real <button>, so it works with the keyboard and
 * screen readers; one that can't be booked says why when it's tapped. The
 * orange handle can also be dragged: with the mouse from anywhere on the
 * dial, with a finger from the handle, so that swiping over the rest of the
 * dial still scrolls the page.
 */

import { formatHour } from '../lib/time.js';

const SWEEP = 130;          // degrees to each side of the top
const REST = -SWEEP;        // where the needle waits while there's no time
const MIDDLE = 150;         // the drawing is 300 x 300

const face = document.getElementById('clockFace');
const readout = document.getElementById('clockReadoutTime');
const hint = document.getElementById('clockReadoutHint');
const help = document.getElementById('clockHelp');
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

let day = null;             // { open, close, hours: [{ time, available }], taken: [time], time, duration }
let drawn = '';             // which day and hours the numbers on the dial are for
let onPick = () => {};
let needle, arc, ticks, hatches, grip;

const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clock = (at) => `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const angleOf = (at) => -SWEEP + 2 * SWEEP * (at - day.open) / (day.close - day.open);
const point = (degrees, radius) => {
    const turn = degrees * Math.PI / 180;
    return [MIDDLE + radius * Math.sin(turn), MIDDLE - radius * Math.cos(turn)];
};

/* ---------- drawing ---------- */

const HELP = 'Tocá una hora, o arrastrá el punto naranja.';

const DRAWING = `
<svg viewBox="0 0 300 300" aria-hidden="true" focusable="false">
  <defs>
    <pattern id="tachoTaken" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="7" height="7" fill="#1c1c1c"/><rect width="2.6" height="7" fill="#565656"/>
    </pattern>
  </defs>
  <path class="tacho-track" fill="none" stroke="#2a2a2a" stroke-width="16"/>
  <g class="tacho-hatches" fill="none" stroke="url(#tachoTaken)" stroke-width="16"></g>
  <path class="tacho-arc" fill="none" stroke="#ff8b00" stroke-width="16"/>
  <g class="tacho-ticks"></g>
  <g class="tacho-needle"><path d="M145.8 164L148.9 44L151.1 44L154.2 164Z" fill="#ff3b1f"/></g>
  <circle cx="150" cy="150" r="13" fill="#1a1a1a" stroke="#ff8b00" stroke-width="3"/>
</svg>
<span class="tacho-grip" aria-hidden="true"></span>`;

function arcPath(from, to, radius) {
    if (to - from < 0.2) return '';
    const [x1, y1] = point(from, radius);
    const [x2, y2] = point(to, radius);
    return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${radius} ${radius} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function place(node, at, radius) {
    const [x, y] = point(angleOf(at), radius);
    node.style.left = `${x / 3}%`;
    node.style.top = `${y / 3}%`;
}

/* Why nobody can start at that hour, or '' when it's free. */
function whyNot(at) {
    const hour = day.hours.find((item) => minutes(item.time) === at);
    if (hour?.available) return '';

    const long = `${day.duration} ${day.duration === 1 ? 'hora' : 'horas'}`;
    const name = formatHour(clock(at));
    if (at >= day.close) return `A las ${name} cerramos.`;
    if (at + day.duration * 60 > day.close) return `A las ${name} no alcanza para ${long}: cerramos a las ${formatHour(clock(day.close))}`;
    if (hour) return `A las ${name} no hay simuladores libres para ${long}.`;
    return `Ya es tarde para reservar a las ${name}`;
}

/* The numbers, once per day and duration (redrawing them would lose the focus). */
function drawNumbers() {
    face.querySelectorAll('.tacho-hour').forEach((node) => node.remove());

    for (let at = day.open; at <= day.close; at += 60) {
        const reason = whyNot(at);
        const node = document.createElement('button');
        node.type = 'button';
        node.className = `tacho-hour ${reason ? 'off' : 'free'}`;
        node.dataset.at = String(at);
        node.dataset.time = clock(at);
        node.textContent = `${Math.floor(at / 60) % 12 || 12}${at % 60 ? `:${String(at % 60).padStart(2, '0')}` : ''}`;
        if (at < 720) node.append(Object.assign(document.createElement('small'), { textContent: 'AM' }));
        node.setAttribute('role', 'option');
        node.setAttribute('aria-label', reason || formatHour(clock(at)));
        if (reason) {
            node.setAttribute('aria-disabled', 'true');
            node.tabIndex = -1;
            node.title = reason;
            if (day.taken.includes(clock(at))) node.classList.add('taken');
        }
        place(node, at, 80);
        face.append(node);
    }

    const marks = [];
    for (let at = day.open; at <= day.close; at += 15) {
        const whole = (at - day.open) % 60 === 0;
        const [x1, y1] = point(angleOf(at), 110);
        const [x2, y2] = point(angleOf(at), whole ? 100 : 105);
        marks.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${whole ? '#eee' : '#5a5a5a'}" stroke-width="${whole ? 3 : 1.4}"/>`);
    }
    ticks.innerHTML = marks.join('');
    hatches.innerHTML = day.taken.map((time) =>
        `<path d="${arcPath(angleOf(minutes(time)), angleOf(Math.min(day.close, minutes(time) + 60)), 122)}"/>`).join('');
}

function tell(text, wrong = false) {
    if (!help || help.textContent === text) return;
    help.textContent = text;
    help.classList.toggle('is-wrong', wrong);
}

function say(time) {
    face.classList.toggle('is-waiting', Boolean(day) && !time);
    if (!day) {
        readout.textContent = '--:--';
        hint.textContent = 'Primero elegí la fecha';
    } else if (!time) {
        readout.textContent = 'ELEGÍ';
        hint.textContent = 'tu hora de inicio';
    } else {
        readout.textContent = formatHour(time);
        hint.textContent = `Hasta ${formatHour(clock(minutes(time) + day.duration * 60))}`;
    }
}

/* ---------- movement ---------- */

const move = { angle: REST, turn: 0, span: 0, grow: 0 };
let dragged = null;         // { angle, time } while the needle is being dragged
let sweeping = 0;           // the needle's run to the top when a day lights the dial up
let running = false;
let before = 0;

const goals = () => {
    if (!day) return [REST, 0];
    const time = dragged?.time || day.time;
    const span = time ? day.duration * 60 / (day.close - day.open) * 2 * SWEEP : 0;
    if (dragged) return [dragged.angle, span];
    if (sweeping) return [SWEEP, 0];
    return [time ? angleOf(minutes(time)) : REST, span];
};

function draw() {
    needle.setAttribute('transform', `rotate(${move.angle.toFixed(2)} ${MIDDLE} ${MIDDLE})`);
    arc.setAttribute('d', arcPath(move.angle, Math.min(SWEEP, move.angle + Math.max(0, move.span)), 122));
    const [x, y] = point(move.angle, 122);
    grip.style.left = `${x / 3}%`;
    grip.style.top = `${y / 3}%`;
}

function frame(now) {
    const dt = clamp((now - before) / 1000, 0.001, 0.032) / 6;
    before = now;
    const [angle, span] = goals();
    const [pull, brake] = dragged ? [900, 60] : [130, 19];
    for (let i = 0; i < 6; i += 1) {
        move.turn += (pull * (angle - move.angle) - brake * move.turn) * dt;
        move.angle += move.turn * dt;
        move.grow += (190 * (span - move.span) - 25 * move.grow) * dt;
        move.span += move.grow * dt;
    }
    if (sweeping && (move.angle > SWEEP - 6 || now > sweeping)) sweeping = 0;
    else if (!dragged && !sweeping &&
        Math.abs(angle - move.angle) + Math.abs(move.turn) + Math.abs(span - move.span) + Math.abs(move.grow) < 0.2) {
        Object.assign(move, { angle, span, turn: 0, grow: 0 });
        running = false;
    }
    draw();
    if (running) requestAnimationFrame(frame);
}

function go() {
    if (still.matches) {
        sweeping = 0;
        const [angle, span] = goals();
        Object.assign(move, { angle, span, turn: 0, grow: 0 });
        draw();
    } else if (!running) {
        running = true;
        before = performance.now();
        requestAnimationFrame(frame);
    }
}

/* ---------- what js/reservas.js uses ---------- */

export function initTacho(pick) {
    if (!face) return;
    onPick = pick;
    face.insertAdjacentHTML('afterbegin', DRAWING);
    needle = face.querySelector('.tacho-needle');
    arc = face.querySelector('.tacho-arc');
    ticks = face.querySelector('.tacho-ticks');
    hatches = face.querySelector('.tacho-hatches');
    grip = face.querySelector('.tacho-grip');
    face.querySelector('.tacho-track').setAttribute('d', arcPath(-SWEEP, SWEEP, 122));
    say(null);
    draw();
    listen();
}

/* next: what to show, or null when there's no date yet. */
export function showHours(next) {
    if (!face) return;
    const wasOff = !day;
    day = next?.hours && next.close > next.open ? next : null;
    dragged = null;
    face.classList.toggle('is-empty', !day);

    if (!day) {
        drawn = '';
        face.querySelectorAll('.tacho-hour').forEach((node) => node.remove());
        ticks.replaceChildren();
        hatches.replaceChildren();
        tell(HELP);
    } else {
        const key = JSON.stringify([day.open, day.close, day.hours, day.taken]);
        if (key !== drawn) {
            drawn = key;
            drawNumbers();
        }
        mark(day.time);
        tell(HELP);
        if (wasOff && !still.matches) sweeping = performance.now() + 900;
    }
    say(day?.time);
    go();
}

function mark(time) {
    face.querySelectorAll('.tacho-hour.free').forEach((node) => {
        node.classList.toggle('selected', node.dataset.time === time);
        node.setAttribute('aria-selected', String(node.dataset.time === time));
    });
}

/* ---------- picking ---------- */

function listen() {
    let start = null;
    let justDragged = false;

    const place = (event) => {
        const area = face.getBoundingClientRect();
        const x = event.clientX - area.left - area.width / 2;
        const y = area.top + area.height / 2 - event.clientY;
        return { angle: Math.atan2(x, y) * 180 / Math.PI, away: Math.hypot(x, y) / area.width };
    };
    /* The free start time closest to an angle, and how many minutes away it is. */
    const closest = (angle) => {
        const at = day.open + (angle + SWEEP) / (2 * SWEEP) * (day.close - day.open);
        return day.hours.filter((hour) => hour.available)
            .map((hour) => ({ time: hour.time, off: Math.abs(minutes(hour.time) - at) }))
            .sort((a, b) => a.off - b.off)[0];
    };

    face.addEventListener('pointerdown', (event) => {
        justDragged = false;
        if (!day || event.button !== 0) return;
        if (event.pointerType !== 'mouse' && event.target !== grip) return;
        if (!day.hours.some((hour) => hour.available)) return;
        start = { x: event.clientX, y: event.clientY, id: event.pointerId };
    });

    window.addEventListener('pointermove', (event) => {
        if (!start || event.pointerId !== start.id) return;
        // The hours were reloaded while the needle was held.
        if (!day || (!dragged && justDragged)) { start = null; return; }
        if (!dragged) {
            if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
            justDragged = true;
            sweeping = 0;
            face.classList.add('is-held');
        }
        let { angle } = place(event);
        // Through the gap at the bottom the needle stays at the end it was at.
        const from = dragged ? dragged.angle : move.angle;
        if (Math.abs(angle - from) > 180) angle = from > 0 ? SWEEP : -SWEEP;
        angle = clamp(angle, -SWEEP, SWEEP);
        dragged = { angle, time: closest(angle).time };
        tell(HELP);
        mark(dragged.time);
        say(dragged.time);
        go();
    });

    const end = (event) => {
        if (!start || (event.pointerId !== undefined && event.pointerId !== start.id)) return;
        start = null;
        face.classList.remove('is-held');
        if (!dragged) return;
        const { time } = dragged;
        dragged = null;
        if (event.type === 'pointerup' && time !== day.time) onPick(time);
        else {
            mark(day.time);
            say(day.time);
        }
        go();
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);

    face.addEventListener('click', (event) => {
        // The click that ends a drag isn't a pick of its own.
        if (justDragged) { justDragged = false; return; }
        if (!day) return;
        let at = Number(event.target.closest('.tacho-hour')?.dataset.at);
        if (!at) {
            // Anywhere on the dial counts as the hour it's closest to.
            const { angle, away } = place(event);
            if (away < 0.2 || Math.abs(angle) > SWEEP + 8) return;
            const hour = (angle + SWEEP) / (2 * SWEEP) * (day.close - day.open) / 60;
            at = day.open + 60 * clamp(Math.round(hour), 0, Math.floor((day.close - day.open) / 60));
        }
        const reason = whyNot(at);
        if (!reason) {
            tell(HELP);
            onPick(clock(at));
            return;
        }
        tell(reason, true);
        if (!still.matches) {
            face.querySelector(`.tacho-hour[data-at="${at}"]`)?.animate(
                { translate: ['0', '-4px', '4px', '-2px', '0'] }, { duration: 260 });
        }
    });

    // The orange arc grows with the duration slider, before the hours reload.
    document.getElementById('reservationDuration')?.addEventListener('input', (event) => {
        if (!day?.time) return;
        day.duration = Number(event.target.value);
        if (minutes(day.time) + day.duration * 60 <= day.close) say(day.time);
        go();
    });
}
