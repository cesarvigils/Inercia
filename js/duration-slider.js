/*
 * js/duration-slider.js — how the duration slider (#reservationDuration in
 * reservas.html) looks and moves.
 *
 * The <input type="range"> keeps the whole number of hours and is what
 * js/reservas.js reads. The handle and the orange line are drawn on top of it
 * from --at (0 to 1): they follow the finger exactly, and settle on the
 * chosen hour with a spring when it's released or changed any other way.
 *
 * It stops at the longest booking that fits (setDurationStop): js/reservas.js
 * says how long that is for the chosen day and start time.
 */

const input = document.getElementById('reservationDuration');
const box = input?.closest('.duration-slider');
const value = document.getElementById('durationValue');
const ticks = document.getElementById('durationTicks');
const note = document.getElementById('durationNote');
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

const STIFFNESS = 260;
const DAMPING = 26;

let at = 0;
let speed = 0;
let finger = null;      // 0 to 1 while it's being dragged
let running = false;
let before = 0;
let shown = null;       // the hours the big number says
let stop = Infinity;    // the longest booking that fits
let why = '';
let settled = input?.value;     // what the rest of the page was last told

const limits = () => [Number(input.min), Number(input.max)];
const placeOf = (hours) => {
    const [min, max] = limits();
    return max > min ? Math.min(1, Math.max(0, (hours - min) / (max - min))) : 0;
};
const chosen = () => placeOf(Number(input.value));

function draw() {
    box.style.setProperty('--at', at.toFixed(4));
    // The handle stretches a little the faster it goes.
    box.style.setProperty('--stretch', Math.min(0.28, Math.abs(speed) * 0.09).toFixed(3));

    const [min, max] = limits();
    const hour = min + at * (max - min);
    for (const tick of ticks.children) {
        const hours = Number(tick.dataset.hours);
        tick.classList.toggle('on', hours <= hour + 0.05);
        tick.classList.toggle('beyond', hours > stop);
        tick.style.setProperty('--near', Math.max(0, 1 - Math.abs(hours - hour)).toFixed(3));
    }
}

function frame(now) {
    const dt = Math.min(0.032, (now - before) / 1000 || 0.016);
    before = now;

    if (finger !== null) {
        const next = at + (finger - at) * (1 - Math.exp(-dt * 38));
        speed = (next - at) / dt;
        at = next;
    } else {
        const goal = chosen();
        // Small steps keep the spring steady on slow screens.
        for (let i = 0; i < 4; i += 1) {
            speed += (STIFFNESS * (goal - at) - DAMPING * speed) * (dt / 4);
            at += speed * (dt / 4);
        }
        if (Math.abs(goal - at) < 0.0005 && Math.abs(speed) < 0.005) {
            at = goal;
            speed = 0;
            running = false;
        }
    }

    draw();
    if (running) requestAnimationFrame(frame);
}

function move() {
    if (still.matches) {
        at = chosen();
        speed = 0;
        draw();
    } else if (!running) {
        running = true;
        before = performance.now();
        requestAnimationFrame(frame);
    }
}

function sayHours() {
    const hours = Number(input.value);
    if (hours === shown) return;

    const text = `${hours} ${hours === 1 ? 'hora' : 'horas'}`;
    input.setAttribute('aria-valuetext', text);

    const number = document.createElement('b');
    number.textContent = String(hours);
    value.replaceChildren(number, ` ${hours === 1 ? 'HORA' : 'HORAS'}`);

    // The number rolls up when there are more hours, down when fewer.
    if (shown !== null && !still.matches) {
        number.animate(
            [{ transform: `translateY(${hours > shown ? 70 : -70}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
            { duration: 260, easing: 'cubic-bezier(.2, .9, .3, 1.2)' }
        );
    }
    shown = hours;
}

function changeTo(hours) {
    if (Number(input.value) === hours) return;
    input.value = String(hours);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
}

/* Says why it doesn't go further, or nothing. */
function explain(text) {
    if (note && note.textContent !== text) note.textContent = text;
}

/*
 * The longest booking that fits, and why (null: no limit but the settings').
 * It never changes the hours already chosen; js/reservas.js decides that.
 */
export function setDurationStop(hours, reason = '') {
    if (!box) return;
    stop = hours === null ? Infinity : Math.max(hours, Number(input.value));
    if (reason !== why) explain('');
    why = reason;
    box.style.setProperty('--stop', placeOf(Math.min(stop, Number(input.max))).toFixed(4));
    draw();
}

/* Limits from the booking settings; the chosen hours stay if they still fit. */
export function setDurationLimits(min, max) {
    if (!box) return;
    input.min = String(min);
    input.max = String(max);
    ticks.replaceChildren(...Array.from({ length: max - min + 1 }, (_, i) => {
        const tick = document.createElement('span');
        tick.dataset.hours = String(min + i);
        tick.textContent = String(min + i);
        return tick;
    }));
    settled = input.value;
    at = chosen();
    speed = 0;
    draw();
    sayHours();
}

if (box) {
    const follow = (event) => {
        const area = input.getBoundingClientRect();
        const handle = parseFloat(window.getComputedStyle(box).getPropertyValue('--thumb')) || 28;
        const wanted = Math.max(0, (event.clientX - area.left - handle / 2) / (area.width - handle));
        finger = Math.min(placeOf(Math.min(stop, Number(input.max))), wanted);
        move();
    };
    const letGo = () => {
        if (finger === null) return;
        finger = null;
        box.classList.remove('is-held');
        move();
        window.setTimeout(settle);
    };
    // A browser may skip its own 'change' when the page corrected the value.
    const settle = () => {
        if (finger === null && input.value !== settled) input.dispatchEvent(new Event('change', { bubbles: true }));
    };

    input.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || input.disabled) return;
        box.classList.add('is-held');
        follow(event);
    });
    input.addEventListener('pointermove', (event) => {
        if (finger !== null) follow(event);
    });
    // On window: the mouse can be released anywhere.
    window.addEventListener('pointerup', letGo);
    window.addEventListener('pointercancel', letGo);
    window.addEventListener('blur', letGo);

    // These run before the page's own listeners: nobody sees more hours than fit.
    input.addEventListener('input', () => {
        const tooLong = Number(input.value) > stop;
        if (tooLong) {
            input.value = String(stop);
            window.setTimeout(settle);
        }
        explain(tooLong ? why : '');
        sayHours();
        move();
    });
    input.addEventListener('change', (event) => {
        if (Number(input.value) > stop) input.value = String(stop);
        // Pushed against the stop and let go: nothing changed.
        if (input.value === settled) event.stopImmediatePropagation();
        settled = input.value;
    });
    ticks.addEventListener('click', (event) => {
        const hours = Number(event.target.dataset.hours);
        if (hours > stop) explain(why);
        else if (hours) changeTo(hours);
    });
}
