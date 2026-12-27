/*
 * js/tacho.js — the start time as a sports-car rev counter (#clockFace in
 * reservas.html).
 *
 * js/reservas.js says what to show (showHours) and is told what the customer
 * picks. Every start time is a real <button>, so it works with the keyboard
 * and screen readers. The needle can also be dragged: with the mouse from
 * anywhere on the dial, with a finger from the needle, so that swiping over
 * the rest of the dial still scrolls the page.
 */

import { formatHour } from '../lib/time.js';

const SWEEP = 125;          // degrees to each side of the top
const REST = -SWEEP - 9;    // where the needle waits while there's no time
const MIDDLE = 150;         // the drawing is 300 x 300

const face = document.getElementById('clockFace');
const readout = document.getElementById('clockReadoutTime');
const hint = document.getElementById('clockReadoutHint');
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

let day = null;             // { open, close, hours: [{ time, available }], time, duration }
let drawn = '';             // which day and hours the numbers on the dial are for
let onPick = () => {};
let needle, arc, ticks, grip;

const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const angleOf = (at) => -SWEEP + 2 * SWEEP * (at - day.open) / (day.close - day.open);
const point = (degrees, radius) => {
    const turn = degrees * Math.PI / 180;
    return [MIDDLE + radius * Math.sin(turn), MIDDLE - radius * Math.cos(turn)];
};

/* ---------- drawing ---------- */

const DRAWING = `
<svg viewBox="0 0 300 300" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="tachoRim" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#8d9197"/><stop offset=".28" stop-color="#25272a"/>
      <stop offset=".62" stop-color="#0d0e0f"/><stop offset="1" stop-color="#6d7177"/>
    </linearGradient>
    <radialGradient id="tachoFace" cx=".5" cy=".42" r=".62">
      <stop offset="0" stop-color="#ffe23d"/><stop offset=".7" stop-color="#ffd000"/><stop offset="1" stop-color="#e9ac00"/>
    </radialGradient>
    <linearGradient id="tachoNeedle" x1="0" x2="1">
      <stop offset="0" stop-color="#ff3a2a"/><stop offset=".5" stop-color="#e10600"/><stop offset=".5" stop-color="#a80400"/><stop offset="1" stop-color="#8f0300"/>
    </linearGradient>
    <radialGradient id="tachoHub" cx=".38" cy=".32" r=".8">
      <stop offset="0" stop-color="#55585d"/><stop offset=".55" stop-color="#1a1b1d"/><stop offset="1" stop-color="#050505"/>
    </radialGradient>
  </defs>
  <circle cx="150" cy="150" r="149" fill="url(#tachoRim)"/>
  <circle cx="150" cy="150" r="140" fill="#080808"/>
  <circle cx="150" cy="150" r="136" fill="url(#tachoFace)"/>
  <path class="tacho-track" fill="none" stroke="#000" stroke-opacity=".14" stroke-width="13"/>
  <path class="tacho-arc" fill="none" stroke="#d40000" stroke-width="13"/>
  <g class="tacho-ticks" stroke="#111"></g>
  <g class="tacho-needle">
    <path d="M144 176L148.4 33L151.6 33L156 176Z" fill="#000" opacity=".22" transform="translate(3 4)"/>
    <path d="M144 176L148.4 33L151.6 33L156 176Z" fill="url(#tachoNeedle)"/>
  </g>
  <circle cx="150" cy="150" r="21" fill="url(#tachoRim)"/>
  <circle cx="150" cy="150" r="18" fill="url(#tachoHub)"/>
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

/* The numbers, once per day and duration (redrawing them would lose the focus). */
function drawNumbers() {
    face.querySelectorAll('.tacho-hour').forEach((node) => node.remove());
    ticks.replaceChildren();

    const starts = new Map(day.hours.map((hour) => [minutes(hour.time), hour]));
    // Every mark from opening to closing: the ones nobody can start at are plain text.
    for (let at = day.open; at <= day.close; at += 60) {
        const hour = starts.get(at);
        const node = document.createElement(hour ? 'button' : 'span');
        node.className = 'tacho-hour';
        node.textContent = `${Math.floor(at / 60) % 12 || 12}${at % 60 ? `:${String(at % 60).padStart(2, '0')}` : ''}`;
        if (at < 720) node.append(Object.assign(document.createElement('small'), { textContent: 'AM' }));
        if (hour) {
            node.type = 'button';
            node.dataset.time = hour.time;
            node.disabled = !hour.available;
            node.setAttribute('role', 'option');
            node.setAttribute('aria-label', `${formatHour(hour.time)}${hour.available ? '' : ', ya reservado'}`);
            if (!hour.available) {
                node.classList.add('taken');
                node.title = 'Ya reservado';
            }
        } else node.setAttribute('aria-hidden', 'true');
        place(node, at, 86);
        face.append(node);
    }

    const marks = [];
    for (let at = day.open; at <= day.close; at += 15) {
        const whole = (at - day.open) % 60 === 0;
        const [x1, y1] = point(angleOf(at), 117);
        const [x2, y2] = point(angleOf(at), whole ? 103 : 111);
        marks.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke-width="${whole ? 3.4 : 1.4}"/>`);
    }
    ticks.innerHTML = marks.join('');
}

function say(time) {
    if (!day) {
        readout.textContent = '--:--';
        hint.textContent = 'Elegí una fecha';
    } else if (!time) {
        readout.textContent = '--:--';
        hint.textContent = 'Elegí una hora';
    } else {
        const end = minutes(time) + day.duration * 60;
        readout.textContent = formatHour(time);
        hint.textContent = `Hasta ${formatHour(`${Math.floor(end / 60)}:${end % 60}`)}`;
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
    arc.setAttribute('d', arcPath(move.angle, Math.min(SWEEP, move.angle + Math.max(0, move.span)), 126));
    const [x, y] = point(move.angle, 104);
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
    grip = face.querySelector('.tacho-grip');
    face.querySelector('.tacho-track').setAttribute('d', arcPath(-SWEEP, SWEEP, 126));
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
    } else {
        const key = JSON.stringify([day.open, day.close, day.hours]);
        if (key !== drawn) {
            drawn = key;
            drawNumbers();
        }
        mark(day.time);
        if (wasOff && !still.matches) sweeping = performance.now() + 900;
    }
    say(day?.time);
    go();
}

function mark(time) {
    face.querySelectorAll('button.tacho-hour').forEach((node) => {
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
        const button = event.target.closest('button.tacho-hour');
        if (button) {
            if (!button.disabled) onPick(button.dataset.time);
            return;
        }
        const { angle, away } = place(event);
        const near = closest(angle);
        if (away > 0.2 && Math.abs(angle) <= SWEEP + 6 && near?.off <= 30) onPick(near.time);
    });

    // The red arc grows with the duration slider, before the hours reload.
    document.getElementById('reservationDuration')?.addEventListener('input', (event) => {
        if (!day?.time) return;
        day.duration = Number(event.target.value);
        if (minutes(day.time) + day.duration * 60 <= day.close) say(day.time);
        go();
    });
}
