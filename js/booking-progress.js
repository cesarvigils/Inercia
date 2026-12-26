/*
 * js/booking-progress.js
 *
 * The booking page's motion and progress, on top of js/reservas.js without
 * touching its logic: it only listens.
 *   - #bookingSteps: which steps are done and which is next.
 *   - The steering wheels turn: the free ones when an hour is chosen, and
 *     each one when it's picked.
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

function doneSteps() {
    return [
        Boolean($('reservationDate')?.value && $('reservationTime')?.value),
        base > 0,
        Boolean(document.querySelector('input[name="payment"]:checked'))
    ];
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

    // The bar only fills in order: paying first doesn't skip a step.
    $('bookingSteps')?.style.setProperty('--done', next === -1 ? steps.length : next);
}

/* ---------- steering wheels ---------- */

/* degrees: where the wheel goes, always ending straight. */
function turn(card, degrees, { duration, delay = 0 }) {
    if (still.matches) return;
    card?.querySelector('.simulator-wheel')?.animate(
        [0, ...degrees, 0].map((angle) => ({ rotate: `${angle}deg` })),
        { duration, delay, easing: 'cubic-bezier(.45, .05, .3, 1)' }
    );
}

document.addEventListener('click', (event) => {
    const id = event.target.closest('.simulator-card')?.dataset.id;
    if (!id) return;
    // js/reservas.js has already marked it (or redrawn it) by now.
    const card = document.querySelector(`.simulator-card[data-id="${CSS.escape(id)}"]`);
    if (card?.classList.contains('selected')) turn(card, [-120, 85], { duration: 1100 });
    else turn(card, [40], { duration: 450 });
});

/* A new hour: the wheels of the free simulators check their steering. */
let checkSteering = false;

function steerFree() {
    if (!checkSteering) return;
    const free = [...document.querySelectorAll('.simulator-card:not(.unavailable)')];
    if (!free.length) return;
    checkSteering = false;
    free.forEach((card, index) => turn(card, [-45, 30], { duration: 900, delay: index * 50 }));
}

const redrawn = new MutationObserver(steerFree);
['standardGrid', 'premiumGrid'].forEach((id) => $(id) && redrawn.observe($(id), { childList: true }));

$('reservationDate')?.addEventListener('change', updateSteps);
$('reservationTime')?.addEventListener('change', (event) => {
    updateSteps();
    if (!event.target.value) return;
    checkSteering = true;
    track('reserva_hora');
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
