/*
 * js/hour-dial.js — the start time as a clock (#clockFace in reservas.html):
 * the booking is an orange arc from the hour it starts to the hour it ends.
 *
 * js/reservas.js says what to show (showHours) and is told what the customer
 * picks. Every hour is a real <button>, so it works with the keyboard and
 * screen readers; one that can't be booked says why when it's tapped. The
 * arc can also be dragged: with the mouse from anywhere on the dial, with a
 * finger from its white handle, so that swiping over the rest of the dial
 * still scrolls the page. Dragged, it stops where the booking no longer fits;
 * the free hours past that are picked by tapping them.
 */

import { formatHour } from '../lib/time.js';

const MIDDLE = 150;         // the drawing is 300 x 300
const RING = 120;           // radius of the ring the arc runs on
const NUMBERS = 82;         // and of the numbers
const CAP = 7;              // degrees the arc's round end takes

const HELP = 'Tocá una hora, o arrastrá el punto blanco.';
const FIRST = 'Primero elegí la fecha.';

const face = document.getElementById('clockFace');
const readout = document.getElementById('clockReadoutTime');
const hint = document.getElementById('clockReadoutHint');
const help = document.getElementById('clockHelp');
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

let day = null;             // { open, close, hours: [{ time, available }], taken: [time], time, duration }
let drawn = null;           // which day and hours the numbers on the dial are for
let onPick = () => {};
let onNoDate = () => {};
let track, arc, hatches, grip;

const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const clock = (at) => `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/*
 * Degrees from the top. Like a real clock, unless the day is longer than its
 * 12 hours: then the turn is shared between all of them, or two hours would
 * be on the same spot.
 */
const turn = () => (day && day.close - day.open > 720 ? day.close - day.open + 60 : 720);
const angleOf = (at) => (turn() === 720 ? at / 2 : (at - day.open) * 360 / turn() + 180);
const point = (degrees, radius) => {
    const a = degrees * Math.PI / 180;
    return [MIDDLE + radius * Math.sin(a), MIDDLE - radius * Math.cos(a)];
};
const freeStarts = () => day.hours.filter((hour) => hour.available).map((hour) => minutes(hour.time));

/* The first and last start time that can be reached from one without crossing any that isn't free. */
function reach(at) {
    const free = new Set(freeStarts());
    let [first, last] = [at, at];
    while (free.has(first - 60)) first -= 60;
    while (free.has(last + 60)) last += 60;
    return [first, last];
}

/* ---------- drawing ---------- */

const DRAWING = `
<svg viewBox="0 0 300 300" aria-hidden="true" focusable="false" fill="none">
  <defs>
    <pattern id="dialTaken" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="7" height="7" fill="#1c1c1c"/><rect width="2.6" height="7" fill="#525252"/>
    </pattern>
  </defs>
  <circle cx="150" cy="150" r="${RING}" stroke="#171717" stroke-width="30"/>
  <path class="dial-track" pathLength="1" stroke="#2b2b2b" stroke-width="30"/>
  <g class="dial-hatches" stroke="url(#dialTaken)" stroke-width="30"></g>
  <path class="dial-arc" stroke="#ff8b00" stroke-width="30" stroke-linecap="round"/>
</svg>
<span class="dial-grip" aria-hidden="true"></span>`;

function arcPath(from, to) {
    const end = Math.min(Math.max(to, from + 0.1), from + 359.9);
    const [x1, y1] = point(from, RING);
    const [x2, y2] = point(end, RING);
    return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${RING} ${RING} 0 ${end - from > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

/* Why nobody can start at that hour, or '' when it's free. */
function whyNot(at) {
    const hour = day.hours.find((item) => minutes(item.time) === at);
    if (hour?.available) return '';

    const long = `${day.duration} ${day.duration === 1 ? 'hora' : 'horas'}`;
    const name = formatHour(clock(at));
    if (at < day.open || at > day.close) return `A las ${name} está cerrado.`;
    if (at === day.close) return `A las ${name} cerramos.`;
    if (at + day.duration * 60 > day.close) return `A las ${name} no alcanza para ${long}: cerramos a las ${formatHour(clock(day.close))}`;
    if (hour) return `A las ${name} no hay simuladores libres para ${long}.`;
    return `Ya es tarde para reservar a las ${name}`;
}

/* The numbers, once per day and duration (redrawing them would lose the focus). */
function drawNumbers() {
    face.querySelectorAll('.dial-hour').forEach((node) => node.remove());

    // A whole clock, starting from the opening hour.
    const open = day ? day.open : 720;
    for (let at = open; at < open + turn(); at += 60) {
        const reason = day ? whyNot(at) : FIRST;
        const node = document.createElement('button');
        node.type = 'button';
        node.className = `dial-hour ${reason ? 'off' : 'free'}`;
        node.dataset.at = String(at);
        node.dataset.time = clock(at % 1440);
        node.textContent = `${Math.floor(at / 60) % 12 || 12}${at % 60 ? `:${String(at % 60).padStart(2, '0')}` : ''}`;
        if (day && at < 720 && at <= day.close) node.append(Object.assign(document.createElement('small'), { textContent: 'AM' }));
        node.setAttribute('role', 'option');
        node.setAttribute('aria-label', reason || formatHour(clock(at)));
        if (reason) {
            node.setAttribute('aria-disabled', 'true');
            node.tabIndex = -1;
            if (day?.taken.includes(clock(at))) node.classList.add('taken');
        }
        const [x, y] = point(angleOf(at), NUMBERS);
        node.style.left = `${x / 3}%`;
        node.style.top = `${y / 3}%`;
        face.append(node);
    }

    track.setAttribute('d', day ? arcPath(angleOf(day.open), angleOf(day.close)) : '');
    hatches.innerHTML = day ? day.taken.map((time) =>
        `<path d="${arcPath(angleOf(minutes(time)), angleOf(Math.min(day.close, minutes(time) + 60)))}"/>`).join('') : '';
}

function tell(text, wrong = false) {
    if (help.textContent !== text) help.textContent = text;
    help.classList.toggle('is-wrong', wrong);
}

function say(time) {
    if (!day) {
        readout.textContent = '--:--';
        hint.textContent = 'Elegí la fecha';
    } else if (!time) {
        readout.textContent = '--:--';
        hint.textContent = 'Elegí la hora';
    } else {
        readout.textContent = formatHour(time);
        hint.textContent = `Hasta ${formatHour(clock(minutes(time) + day.duration * 60))}`;
    }
}

/* ---------- movement ---------- */

const move = { at: 0, speed: 0, span: 0, grow: 0 };     // in minutes
let dragged = null;         // { at, time } while the arc is being dragged
let running = false;
let before = 0;

const goals = () => {
    const time = dragged?.time || day.time;
    return [
        dragged ? dragged.at : time ? minutes(time) : freeStarts()[0] ?? day.open,
        time ? day.duration * 60 : 0
    ];
};

function draw() {
    const from = angleOf(move.at);
    const to = angleOf(move.at + Math.max(0, move.span)) - CAP;
    arc.setAttribute('d', move.span > 4 ? arcPath(from, to) : '');
    const [x, y] = point(from, RING);
    grip.style.left = `${x / 3}%`;
    grip.style.top = `${y / 3}%`;
}

function settle() {
    const [at, span] = goals();
    Object.assign(move, { at, span, speed: 0, grow: 0 });
    draw();
}

function frame(now) {
    if (!day) {
        running = false;
        return;
    }
    const dt = clamp((now - before) / 1000, 0.001, 0.032) / 6;
    before = now;
    const [at, span] = goals();
    const [pull, brake] = dragged ? [900, 60] : [170, 23];
    for (let i = 0; i < 6; i += 1) {
        move.speed += (pull * (at - move.at) - brake * move.speed) * dt;
        move.at += move.speed * dt;
        move.grow += (170 * (span - move.span) - 24 * move.grow) * dt;
        move.span += move.grow * dt;
    }
    if (!dragged && Math.abs(at - move.at) + Math.abs(move.speed) + Math.abs(span - move.span) + Math.abs(move.grow) < 0.5) {
        running = false;
        settle();
        return;
    }
    draw();
    requestAnimationFrame(frame);
}

function go() {
    if (!day) return;
    if (still.matches) settle();
    else if (!running) {
        running = true;
        before = performance.now();
        requestAnimationFrame(frame);
    }
}

/* ---------- what js/reservas.js uses ---------- */

/* pick(time): the customer chose an hour. noDate(): they tried to before choosing a date. */
export function initDial(pick, noDate) {
    if (!face) return;
    onPick = pick;
    onNoDate = noDate;
    face.insertAdjacentHTML('afterbegin', DRAWING);
    track = face.querySelector('.dial-track');
    arc = face.querySelector('.dial-arc');
    hatches = face.querySelector('.dial-hatches');
    grip = face.querySelector('.dial-grip');
    listen();
    showHours(null);
}

/* next: what to show, or null when there's no date yet. */
export function showHours(next) {
    if (!face) return;
    const wasOff = !day;
    day = next?.hours && next.close > next.open ? next : null;
    dragged = null;
    face.classList.toggle('is-empty', !day);

    const key = JSON.stringify(day && [day.open, day.close, day.hours, day.taken]);
    if (key !== drawn) {
        drawn = key;
        drawNumbers();
        tell(day ? HELP : FIRST);
    }
    mark(day?.time);
    say(day?.time);
    if (!day) {
        arc.setAttribute('d', '');
    } else if (wasOff) {
        // Nothing to move from: the arc grows from its own hour.
        Object.assign(move, { at: goals()[0], span: 0, speed: 0, grow: 0 });
        draw();
    }
    go();
}

function mark(time) {
    face.querySelectorAll('.dial-hour.free').forEach((node) => {
        node.classList.toggle('selected', node.dataset.time === time);
        node.setAttribute('aria-selected', String(node.dataset.time === time));
    });
}

/* Says why that hour can't be chosen, and shakes its number. */
function refuse(at) {
    tell(whyNot(at), true);
    if (still.matches) return;
    const spot = clock(((at % 720) + 720) % 720);
    [...face.querySelectorAll('.dial-hour')]
        .find((node) => (turn() === 720 ? clock(Number(node.dataset.at) % 720) === spot : Number(node.dataset.at) === at))
        ?.animate({ translate: ['0', '-4px', '4px', '-2px', '0'] }, { duration: 260 });
}

/* ---------- picking ---------- */

function listen() {
    let start = null;
    let justDragged = false;

    /* Where on the dial, in minutes of the day; away: 0 at the centre, 0.5 at the edge. */
    const read = (event) => {
        const area = face.getBoundingClientRect();
        const x = event.clientX - area.left - area.width / 2;
        const y = area.top + area.height / 2 - event.clientY;
        const degrees = Math.atan2(x, y) * 180 / Math.PI - angleOf(day.open);
        return { at: day.open + ((degrees % 360) + 360) % 360 * turn() / 360, away: Math.hypot(x, y) / area.width };
    };

    face.addEventListener('pointerdown', (event) => {
        justDragged = false;
        if (!day || event.button !== 0) return;
        if (event.pointerType !== 'mouse' && event.target !== grip) return;
        if (!freeStarts().length) return;
        start = { x: event.clientX, y: event.clientY, id: event.pointerId };
    });

    window.addEventListener('pointermove', (event) => {
        if (!start || event.pointerId !== start.id) return;
        // The hours were reloaded while the arc was held.
        if (!day || (!dragged && justDragged)) { start = null; return; }
        if (!dragged) {
            if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
            justDragged = true;
            face.classList.add('is-held');
        }
        if (!dragged) {
            start.from = day.time ? minutes(day.time) : freeStarts()[0];
            start.finger = start.from;
        }
        // How far the finger has gone around, not just where it is: that way
        // the arc can't jump over a taken hour or around the closed ones.
        const step = read(event).at - start.finger;
        start.finger += step - Math.round(step / turn()) * turn();

        const [first, last] = reach(start.from);
        const at = clamp(start.finger, first, last);
        dragged = { at, time: clock(first + Math.round((at - first) / 60) * 60) };

        const wall = start.finger > last + 20 ? last + 60 : start.finger < first - 20 ? first - 60 : null;
        if (wall === null) tell(HELP);
        else if (wall !== start.wall) refuse(wall);
        start.wall = wall;
        mark(dragged.time);
        say(dragged.time);
        go();
    });

    const end = (event) => {
        if (!start || (event.pointerId !== undefined && event.pointerId !== start.id)) return;
        start = null;
        face.classList.remove('is-held');
        // A finger's drag has no click after it to clear this.
        window.setTimeout(() => { justDragged = false; }, 50);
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
        if (!day) {
            tell(FIRST, true);
            onNoDate();
            return;
        }
        let at = Number(event.target.closest('.dial-hour')?.dataset.at || NaN);
        if (Number.isNaN(at)) {
            // Anywhere on the ring counts as the hour it's closest to.
            const spot = read(event);
            if (spot.away < 0.2 || spot.away > 0.5) return;
            at = day.open + Math.round((spot.at - day.open) / 60) * 60;
            if (at >= day.open + turn()) at = day.open;
        }
        const reason = whyNot(at);
        if (!reason) {
            tell(HELP);
            onPick(clock(at));
            return;
        }
        refuse(at);
    });

    // The arc grows with the duration slider, before the hours reload.
    document.getElementById('reservationDuration')?.addEventListener('input', (event) => {
        if (!day?.time) return;
        const duration = Number(event.target.value);
        if (minutes(day.time) + duration * 60 > day.close) return;
        day.duration = duration;
        say(day.time);
        go();
    });
}
