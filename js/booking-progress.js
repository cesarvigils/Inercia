/*
 * js/booking-progress.js
 *
 * The booking page's motion and progress, on top of js/reservas.js without
 * touching its logic: it only listens.
 *   - #bookingSteps: which steps are done and which is next. Its line moves
 *     with the scroll and waits at the first step that's still missing.
 *   - A simulator's steering wheel spins once when it's picked.
 *   - Tells the statistics how far each visit gets (js/analytics.js).
 *
 * With "reduce motion" on in the phone or computer, nothing moves; the steps
 * still update. Styles: css/booking-motion.css.
 */

import '../css/booking-motion.css';
import { track } from './analytics.js';

const $ = (id) => document.getElementById(id);
const still = window.matchMedia('(prefers-reduced-motion: reduce)');

/* ---------- progress ---------- */

const steps = [...document.querySelectorAll('#bookingSteps [data-step]')];
let base = 0;
let reachable = 0;

/* A step only counts once the ones before it are done, whatever the order they were filled in. */
function doneSteps() {
    const filled = [
        Boolean($('reservationDate')?.value && $('reservationTime')?.value),
        base > 0,
        Boolean(document.querySelector('input[name="payment"]:checked'))
    ];
    return filled.map((_, index) => filled.slice(0, index + 1).every(Boolean));
}

function updateSteps() {
    const done = doneSteps();
    const next = done.indexOf(false);

    steps.forEach((step, index) => {
        step.classList.toggle('is-done', done[index]);
        const link = step.querySelector('a');
        if (index === next) link.setAttribute('aria-current', 'step');
        else link.removeAttribute('aria-current');
        step.querySelector('.booking-step-state').textContent = done[index] ? ' (listo)' : '';
    });

    // The line can't go past the first step that's still missing.
    reachable = next === -1 ? steps.length - 1 : next;
    moveLine();
}

/* ---------- the line follows the scroll ---------- */

const READING_LINE = 0.45;   // of the window's height, from the top

/* 0 at step 1, 1 when step 2 gets to the reading line, 2 at step 3. */
function scrolledTo() {
    const line = window.innerHeight * READING_LINE;
    const tops = steps.map((step) => $(`paso${step.dataset.step}`).getBoundingClientRect().top);
    let at = 0;
    for (let i = 0; i < tops.length - 1; i += 1) {
        at += Math.min(1, Math.max(0, (line - tops[i]) / (tops[i + 1] - tops[i])));
    }
    return at;
}

function moveLine() {
    $('bookingSteps')?.style.setProperty('--done', Math.min(scrolledTo(), reachable).toFixed(3));
}

let queued = false;
function onScroll() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
        queued = false;
        moveLine();
    });
}

window.addEventListener('scroll', onScroll, { passive: true });
window.addEventListener('resize', onScroll);

/* ---------- steering wheels ---------- */

/* One full spin in place: forward when picked, back when let go. */
document.addEventListener('click', (event) => {
    const id = event.target.closest('.simulator-card')?.dataset.id;
    if (!id || still.matches) return;
    // js/reservas.js has already marked it (or redrawn it) by now.
    const card = document.querySelector(`.simulator-card[data-id="${CSS.escape(id)}"]`);
    const wheel = card?.querySelector('.simulator-wheel');
    if (!wheel) return;
    wheel.getAnimations().forEach((animation) => animation.cancel());
    wheel.animate(
        { rotate: ['0deg', card.classList.contains('selected') ? '360deg' : '-360deg'] },
        { duration: 900, easing: 'cubic-bezier(.3, 0, .2, 1)' }
    );
});

$('reservationDate')?.addEventListener('change', updateSteps);
$('reservationTime')?.addEventListener('change', (event) => {
    updateSteps();
    if (event.target.value) track('reserva_hora');
});

document.addEventListener('reservation:summary', (event) => {
    base = Number(event.detail?.base) || 0;
    updateSteps();
    if (base > 0) track('reserva_simulador');
});

/* ---------- payment ---------- */

document.querySelectorAll('input[name="payment"]').forEach((input) => {
    input.addEventListener('change', (event) => {
        updateSteps();
        // isTrusted: picked by the person, not by the page.
        if (input.checked && event.isTrusted) track('reserva_pago', { metodo: input.value });
    });
});

updateSteps();
