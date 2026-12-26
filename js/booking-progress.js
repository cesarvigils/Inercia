/*
 * js/booking-progress.js
 *
 * The booking page's motion and progress, on top of js/reservas.js without
 * touching its logic: it only listens.
 *   - #bookingSteps: which steps are done and which is next.
 *   - Dates, hours and simulators come in one after another; a chosen
 *     simulator turns its wheel; the total counts to its new value.
 *   - Tells the statistics how far each visit gets (js/analytics.js).
 *
 * With "reduce motion" on in the phone or computer, nothing moves; the steps
 * still update. Styles: css/booking-motion.css.
 */

import '../css/booking-motion.css';
import { track } from './analytics.js';

const $ = (id) => document.getElementById(id);
const still = window.matchMedia('(prefers-reduced-motion: reduce)');
const DAYS_MS = 700;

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

/* ---------- entrances ---------- */

/* The pickers are redrawn on every tap, so the entrance is a class that is
   on only while it should play. */
function enter(container) {
    if (!container || still.matches) return;
    container.classList.remove('is-entering');
    void container.offsetWidth;
    container.classList.add('is-entering');
    clearTimeout(container.enterTimer);
    container.enterTimer = setTimeout(() => container.classList.remove('is-entering'), DAYS_MS);
}

function enterOnFirstDraw(container, selector) {
    if (!container) return;
    const observer = new MutationObserver(() => {
        if (!container.querySelector(selector)) return;
        observer.disconnect();
        enter(container);
    });
    observer.observe(container, { childList: true });
}

enterOnFirstDraw($('calendarWidget'), '.calendar-day');
enterOnFirstDraw($('standardGrid'), '.simulator-card');
enterOnFirstDraw($('premiumGrid'), '.simulator-card');

$('reservationDate')?.addEventListener('change', () => {
    enter($('clockFace'));
    updateSteps();
});

$('reservationTime')?.addEventListener('change', (event) => {
    updateSteps();
    if (event.target.value) track('reserva_hora');
});

/* ---------- simulators ---------- */

document.addEventListener('click', (event) => {
    const card = event.target.closest('.simulator-card');
    if (!card || still.matches) return;
    // js/reservas.js has already marked it (or redrawn it) by now.
    const current = document.querySelector(`.simulator-card.selected[data-id="${CSS.escape(card.dataset.id || '')}"]`);
    if (!current) return;
    current.animate(
        [{ transform: 'scale(.97)' }, { transform: 'scale(1.015)' }, { transform: 'scale(1)' }],
        { duration: 260, easing: 'ease-out' }
    );
    current.querySelector('img')?.animate(
        [{ rotate: '0deg' }, { rotate: '-32deg' }, { rotate: '18deg' }, { rotate: '0deg' }],
        { duration: 620, easing: 'cubic-bezier(.3,.7,.3,1)' }
    );
});

/* ---------- total ---------- */

const totalEl = $('reservationTotal');
let shownTotal = 0;
let frame = 0;

function countTo(total) {
    cancelAnimationFrame(frame);
    const from = shownTotal;
    shownTotal = total;
    if (!totalEl || from === total || still.matches) return;

    const finalText = totalEl.textContent;
    const start = performance.now();
    const step = (now) => {
        const t = Math.min(1, (now - start) / 420);
        if (t === 1) {
            totalEl.textContent = finalText;
            return;
        }
        const value = Math.round(from + (total - from) * (1 - (1 - t) ** 3));
        totalEl.textContent = `L ${value.toLocaleString('es-HN')}`;
        frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
}

document.addEventListener('reservation:summary', (event) => {
    base = Number(event.detail?.base) || 0;
    countTo(Number(event.detail?.total) || 0);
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
