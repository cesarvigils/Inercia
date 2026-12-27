/*
 * js/duration-slider.js — how the duration slider (#reservationDuration in
 * reservas.html) looks and moves.
 *
 * The <input type="range"> keeps the whole number of hours and is what
 * js/reservas.js reads. The handle and the orange line are drawn on top of it
 * from --at (0 to 1): they follow the finger exactly, and settle on the
 * chosen hour with a spring when it's released or changed any other way.
 */

const input = document.getElementById('reservationDuration');
const box = input?.closest('.duration-slider');
const value = document.getElementById('durationValue');
const ticks = document.getElementById('durationTicks');
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

const STIFFNESS = 260;
const DAMPING = 26;

let at = 0;
let speed = 0;
let finger = null;      // 0 to 1 while it's being dragged
let running = false;
let before = 0;
let shown = null;       // the hours the big number says

const limits = () => [Number(input.min), Number(input.max)];
const chosen = () => {
    const [min, max] = limits();
    return max > min ? (Number(input.value) - min) / (max - min) : 0;
};

function draw() {
    box.style.setProperty('--at', at.toFixed(4));
    // The handle stretches a little the faster it goes.
    box.style.setProperty('--stretch', Math.min(0.28, Math.abs(speed) * 0.09).toFixed(3));

    const [min, max] = limits();
    const hour = min + at * (max - min);
    for (const tick of ticks.children) {
        const hours = Number(tick.dataset.hours);
        tick.classList.toggle('on', hours <= hour + 0.05);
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
    at = chosen();
    speed = 0;
    draw();
    sayHours();
}

if (box) {
    const follow = (event) => {
        const area = input.getBoundingClientRect();
        const handle = parseFloat(window.getComputedStyle(box).getPropertyValue('--thumb')) || 28;
        finger = Math.min(1, Math.max(0, (event.clientX - area.left - handle / 2) / (area.width - handle)));
        move();
    };
    const letGo = () => {
        if (finger === null) return;
        finger = null;
        box.classList.remove('is-held');
        move();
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

    input.addEventListener('input', () => {
        sayHours();
        move();
    });
    ticks.addEventListener('click', (event) => {
        if (event.target.dataset.hours) changeTo(Number(event.target.dataset.hours));
    });
}
