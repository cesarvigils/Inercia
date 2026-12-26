/*
 * js/booking-progress.js
 *
 * The booking page's motion and progress, on top of js/reservas.js without
 * touching its logic: it only listens.
 *   - #bookingSteps: which steps are done and which is next.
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
