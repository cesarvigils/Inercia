/*
 * js/reservas.js
 *
 * The main booking page controller for reservas.html. This is the
 * largest and most stateful frontend file in the project (~3500 lines),
 * driving the whole "pick a date/time/duration -> pick simulators ->
 * pick a payment method -> submit" flow. js/paypal-checkout.js handles
 * only the PayPal-specific button/checkout UI; everything else about the
 * booking form lives here.
 *
 * Rough map (search for the ALL-CAPS section banners below to jump
 * around; they already exist in the file, this is just an index):
 *   HELPERS              money()/setText() formatting utils.
 *   ELEMENTS             Cached references to the form's DOM nodes.
 *   STATE                In-memory state: selected rigs, current profile,
 *                        current payment-access flags, etc.
 *   API                  api() - authenticated fetch() wrapper, same
 *                        pattern as js/paypal-checkout.js's api().
 *   MESSAGE / AVISOS / MODAL DE "INICIÁ SESIÓN"
 *                        Inline status text, the success notice
 *                        (showNotice() from js/notice.js) and the
 *                        "you must log in" modal — used instead of
 *                        window.alert()/confirm() for a consistent UI.
 *   CALENDAR + CLOCK / TIME HELPERS / DURATIONS
 *                        Step 01's date and hour pickers: a calendar grid
 *                        (dateSelect) and a circular clock face
 *                        (timeSelect) — both are now hidden <input>s that
 *                        these widgets keep in sync (.value + a dispatched
 *                        'change' event), so every other function that
 *                        reads/listens to them still works unchanged. All
 *                        the data both need — which dates are open and
 *                        which hours on the selected date are still
 *                        bookable — comes from one loadCalendar() call to
 *                        GET /api/reservations/calendar (see
 *                        api/reservations/calendar.js), computed there
 *                        from the same booking rules as
 *                        api/_lib/reservations.js so the UI never offers a
 *                        slot the API would reject anyway. Re-picking a
 *                        date/hour afterward is a pure client-side
 *                        re-render, no extra request.
 *   CONFIG               loadConfig() - fetches
 *                        /api/reservations/config on page load.
 *   SIMULATOR CARD / RENDER RIGS / AVAILABILITY
 *                        Renders the rig picker and checks
 *                        /api/reservations/availability whenever the
 *                        date/time/duration changes, to grey out rigs
 *                        that are already booked.
 *   LOCAL PRICE PREVIEW / SUMMARY
 *                        Client-side price estimate shown before
 *                        submitting (for UX only — the server always
 *                        recomputes the authoritative price with the same
 *                        lib/pricing-engine.js, see api/_lib/booking-pricing.js).
 *   USER PROFILE / AUTH  Loads the signed-in user's Firestore profile
 *                        (name/email/phone) and reacts to login/logout.
 *   DATE CHANGE / TIME CHANGE / DURATION CHANGE
 *                        Re-run availability/pricing when those fields change.
 *   PAYMENT METHOD       Toggles the transfer-proof upload block, and
 *                        updatePaymentAccess() enables/disables the
 *                        "efectivo" (pay-in-cash) option based on
 *                        paymentAccess.efectivo (an active-membership
 *                        flag). NOTE: as of this writing,
 *                        api/reservations/create.js's server-side
 *                        `METHODS` set only accepts 'transferencia' — the
 *                        'efectivo' option's actual booking submission
 *                        path (if any) is not in api/reservations/create.js,
 *                        so double-check the current server-side support
 *                        before assuming "efectivo" fully works end to end.
 *                        'paypal' is handled entirely separately via
 *                        js/paypal-checkout.js and api/paypal/*.js.
 *   (unlabeled form submit handler, ~line 2862 onward)
 *                        The "transferencia" submit flow: uploads the
 *                        proof file to Firebase Storage (see USER,
 *                        DATE/TIME, RIG, PAYMENT, CUSTOMER, REQUEST BODY,
 *                        CREATE, SUCCESS sub-sections), then POSTs to
 *                        /api/reservations/create.
 *   INITIALIZE           init() - kicks everything off on page load.
 */

import { auth } from '../firebase-config.js';
import { track } from './analytics.js';
import { ensureContact } from './complete-profile.js';

import { normalizePhone } from '../lib/phone.js';

import { formatHour, formatDateLong, formatDateShort } from '../lib/time.js';

import { setDurationLimits } from './duration-slider.js';
import { showNotice } from './notice.js';

import { bookingLinks } from './booking-links.js';

import { MEMBERSHIPS_OPEN } from '../lib/features.js';
import { monthOf, perksFor } from '../lib/membership-perks.js';

import { describePromo, priceBooking, promoRunsOn, weekdayOf } from '../lib/pricing-engine.js';


import {
    onAuthStateChanged
} from 'firebase/auth';


// Storage is only needed to upload a bank-transfer proof, so it's loaded then.
const loadStorage = () => import('firebase/storage');


const $ =
    (id) =>
        document.getElementById(id);


/* =========================================================
   HELPERS
   ========================================================= */

/* Total para mostrar: "GRATIS" cuando no paga nada (p. ej. horas gratis de la membresía). */
function totalLabel(value) {
    return Number(value) > 0 ? money(value) : 'GRATIS';
}

function money(value) {
    return `L ${Number(value || 0).toLocaleString(
        'es-HN',
        {
            minimumFractionDigits: 0,
            maximumFractionDigits: 2
        }
    )}`;
}


function setText(
    id,
    value = ''
) {
    const element =
        $(id);

    if (!element) {
        return;
    }

    element.textContent =
        value;
}


/* =========================================================
   ELEMENTS
   ========================================================= */

const form =
    $('reservationForm');

const dateSelect =
    $('reservationDate');

const timeSelect =
    $('reservationTime');

const durationSelect =
    $('reservationDuration');

const submitButton =
    $('reservationSubmit');


const grids = {
    standard:
        $('standardGrid'),

    premium:
        $('premiumGrid')
};


const counts = {
    standard:
        $('standardCount'),

    premium:
        $('premiumCount')
};


/* =========================================================
   STATE
   ========================================================= */

const selected =
    new Map();


/*
 * Rigs que el usuario tenía elegidos antes de cambiar fecha,
 * hora o duración. Antes cada cambio borraba la selección;
 * ahora la guardamos aquí y, cuando llega la nueva
 * disponibilidad, volvemos a marcar los que siguen libres
 * (ver holdSelection() / restoreHeldSelection()).
 */
const heldRigIds =
    new Set();


let appConfig =
    null;

let rigs =
    [];

let currentUser =
    null;

let currentProfile =
    null;

let promos =
    [];

// Promoción del código que aplicó el cliente (GET /api/reservations/config?code=).
let codePromo =
    null;

/*
 * Payload from GET /api/reservations/calendar — one row per date in the
 * booking window, each with the full list of hourly start times and
 * whether they're bookable. Fetched once (on load, and again whenever
 * duration changes); clicking a different date or hour afterward is a pure
 * re-render from this, no extra request.
 */
let calendarData =
    null;

let loadingAvailability =
    false;

// Número de la última consulta de disponibilidad (ver availability()).
let availabilityRequest =
    0;

// Número de la última carga del calendario (ver loadCalendar()).
let calendarRequest =
    0;
let paymentAccess = {
    transferencia: true,
    paypal: true,
    efectivo: false
};

/*
 * Membresía del usuario (GET /api/subscription/status): nivel y horas
 * gratis ya usadas por mes, para mostrar el precio de miembro. Solo es una
 * vista previa: el servidor recalcula el precio al reservar.
 */
let memberStatus =
    null;


let loginRequiredShown =
    false;


/* El volante de cada tipo de simulador. */
const WHEELS = {
    standard: '/media/wheel-g29.svg',
    premium: '/media/wheel-fanatec.svg'
};


/* =========================================================
   API
   ========================================================= */

async function api(
    path,
    options = {}
) {

    const headers = {
        ...(options.headers || {})
    };


    /*
     * Firebase ID Token.
     */

    /*
     * calendar y config son públicos e iguales para todos. Sin el
     * Authorization el CDN de Vercel puede servirlos desde su caché
     * (s-maxage): con el token, cada visita de un cliente con sesión
     * volvía a correr las ~10 consultas de candados del calendario en
     * Firestore. Esos endpoints nunca leyeron el usuario.
     */

    if (currentUser && options.auth !== false) {

        const token =
            await currentUser
                .getIdToken();


        headers.Authorization =
            `Bearer ${token}`;
    }


    /*
     * Solo ponemos JSON cuando el body
     * no es FormData.
     */

    if (
        options.body &&
        !(options.body instanceof FormData)
    ) {

        headers[
            'Content-Type'
        ] =
            'application/json';
    }


    const response =
        await fetch(
            path,
            {
                ...options,
                headers
            }
        );


    let data =
        {};


    try {

        data =
            await response.json();

    } catch {

        data =
            {};
    }


    if (!response.ok) {

        console.error(
            '[RESERVAS API]',
            response.status,
            path,
            data
        );


        throw new Error(
            data.error ||
            `Error del servidor (${response.status}).`
        );
    }


    return data;
}


/* =========================================================
   MESSAGE

   IMPORTANTE:

   Además de escribir el mensaje en el panel de la página,
   ahora TAMBIÉN disparamos un alert() nativo para errores
   y éxito, de forma segura (nunca puede romper el flujo).
   ========================================================= */

function message(
    text,
    type = 'info'
) {

    const element =
        $('reservationMessage');


    if (!element) {

        if (text) {

            console.log(
                `[RESERVAS:${type}]`,
                text
            );
        }


        return;
    }


    element.textContent =
        text || '';


    element.dataset.type =
        type;


    element.hidden =
        !text;
}


/* =========================================================
   AVISOS (REEMPLAZA window.alert)

   El modal de aviso vive en js/notice.js (lo comparte con
   paypal-checkout.js). window.alert() puede ser silenciado
   por el navegador sin lanzar ninguna excepción, así que
   nunca dependemos de él para avisar que una reserva salió.
   ========================================================= */


/* =========================================================
   MODAL DE "INICIÁ SESIÓN"

   Se muestra cuando un usuario sin sesión entra a la página
   o intenta reservar. Usa el mismo estilo que el modal de
   login (las mismas clases .auth-modal de css/auth.css). Se cierra con
   ×, Escape o clic afuera — el usuario puede seguir viendo
   horarios y simuladores sin cuenta.
   ========================================================= */

const LOGO_URL =
    '/media/logo.webp';


function openAuthFromLoginRequired(
    tab
) {

    closeLoginRequiredModal();


    const authButton =
        $('authBtn');


    if (authButton) {

        authButton.click();

    } else {

        const authModal =
            $('authModal');


        if (authModal) {

            authModal.inert =
                false;

            authModal.setAttribute(
                'aria-hidden',
                'false'
            );

            authModal.classList.add(
                'open'
            );

            document.body.classList.add(
                'auth-modal-open'
            );
        }
    }


    document
        .querySelector(
            `#authModal [data-auth-tab="${tab}"]`
        )
        ?.click();
}


function createLoginRequiredModal() {

    if (
        $('loginRequiredModal')
    ) {
        return;
    }


    document.body.insertAdjacentHTML(
        'beforeend',
        `
        <div
            class="auth-modal"
            id="loginRequiredModal"
            aria-hidden="true"
            inert
        >
            <div class="auth-modal-backdrop"></div>

            <div
                class="auth-modal-panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby="reservationLoginTitle"
                aria-describedby="reservationLoginText"
            >
                <button
                    type="button"
                    class="auth-modal-close"
                    aria-label="Cerrar"
                >&times;</button>

                <div class="auth-modal-brand">
                    <img src="${LOGO_URL}" alt="Simuladores Inercia">
                </div>

                <div class="auth-heading">
                    <h2 id="reservationLoginTitle">INICIÁ SESIÓN</h2>
                    <p id="reservationLoginText">
                        Necesitás una cuenta de Simuladores Inercia para reservar.
                        Mientras tanto, podés ver horarios y simuladores libres.
                    </p>
                </div>

                <button
                    type="button"
                    class="auth-submit"
                    id="reservationLoginBtn"
                >
                    INICIAR SESIÓN
                </button>

                <div class="auth-divider"><span>O</span></div>

                <p class="auth-switch">
                    ¿No tenés una cuenta?
                    <button type="button" id="reservationRegisterBtn">REGISTRATE</button>
                </p>
            </div>
        </div>
        `
    );


    const modal =
        $('loginRequiredModal');


    $('reservationLoginBtn')
        ?.addEventListener(
            'click',
            () => openAuthFromLoginRequired('login')
        );


    $('reservationRegisterBtn')
        ?.addEventListener(
            'click',
            () => openAuthFromLoginRequired('register')
        );


    modal
        ?.querySelector('.auth-modal-backdrop')
        ?.addEventListener(
            'click',
            closeLoginRequiredModal
        );


    modal
        ?.querySelector('.auth-modal-close')
        ?.addEventListener(
            'click',
            closeLoginRequiredModal
        );


    document.addEventListener(
        'keydown',
        (
            event
        ) => {

            if (
                event.key === 'Escape' &&
                modal?.classList.contains('open')
            ) {

                closeLoginRequiredModal();
            }
        }
    );
}


function openLoginRequiredModal() {

    createLoginRequiredModal();


    const modal =
        $('loginRequiredModal');


    if (!modal) {
        return;
    }


    modal.inert =
        false;


    modal.setAttribute(
        'aria-hidden',
        'false'
    );


    modal.classList.add(
        'open'
    );


    document.body.classList.add(
        'reservation-login-modal-open'
    );


    requestAnimationFrame(
        () => {

            $('reservationLoginBtn')
                ?.focus();
        }
    );
}


function closeLoginRequiredModal() {

    const modal =
        $('loginRequiredModal');


    if (!modal) {
        return;
    }


    if (
        modal.contains(
            document.activeElement
        )
    ) {

        document.activeElement
            ?.blur();
    }


    modal.classList.remove(
        'open'
    );


    modal.setAttribute(
        'aria-hidden',
        'true'
    );


    modal.inert =
        true;


    document.body.classList.remove(
        'reservation-login-modal-open'
    );
}


/* =========================================================
   CALENDAR + CLOCK (step 01)

   dateSelect/timeSelect are now hidden inputs, not <select>s — the
   calendar and clock below are custom widgets that just keep those two
   inputs' .value in sync and dispatch a real 'change' event on them,
   so every other function in this file that reads dateSelect.value /
   timeSelect.value or listens for their 'change' event (loadConfig(),
   makeTimes()'s old caller, availability(), summary(), ...) keeps
   working completely unchanged.

   All the data both widgets need — which dates are open at all, and
   which specific hours on the selected date are still bookable — comes
   from ONE call to /api/reservations/calendar (see loadCalendar()
   below), instead of the old approach of assuming fixed hours/days
   client-side and then querying /api/reservations/availability once per
   candidate hour.
   ========================================================= */

const calendarWidget =
    document.getElementById(
        'calendarWidget'
    );

const clockFace =
    document.getElementById(
        'clockFace'
    );

const clockReadoutTime =
    document.getElementById(
        'clockReadoutTime'
    );

const clockReadoutHint =
    document.getElementById(
        'clockReadoutHint'
    );


function setHiddenValue(
    input,
    value
) {

    if (!input) {
        return;
    }

    input.value =
        value;

    input.dispatchEvent(
        new Event(
            'change',
            { bubbles: true }
        )
    );
}


/*
 * El calendario de cada duración, por unos segundos: mover el control de ida
 * y vuelta no repite la consulta (el servidor también lo guarda 15 s).
 */
const CALENDAR_FRESH_MS = 20_000;
const calendars = new Map();
let calendarLoadedAt = 0;

async function fetchCalendar(duration, fresh) {
    if (fresh) calendars.clear();

    const saved = calendars.get(duration);
    if (saved && Date.now() - saved.at < CALENDAR_FRESH_MS) return saved.data;

    const data = await api(`/api/reservations/calendar?duration=${encodeURIComponent(duration)}`, { auth: false });
    calendars.set(duration, { at: Date.now(), data });
    return data;
}


async function loadCalendar({ fresh = false } = {}) {

    if (!calendarWidget) {
        return;
    }

    const duration =
        durationSelect?.value ||
        1;

    /*
     * Si el cliente cambia la duración dos veces seguidas, la respuesta
     * de la primera puede llegar después que la de la segunda: solo se
     * usa la última pedida, o el reloj mostraba horas de otra duración.
     */
    const request =
        ++calendarRequest;

    let data;

    try {

        data =
            await fetchCalendar(String(duration), fresh);

    } catch (
        error
    ) {

        if (
            request !==
            calendarRequest
        ) {
            return;
        }

        console.error(
            '[RESERVAS] Error cargando calendario:',
            error
        );

        /*
         * Las horas viejas eran de otra duración: no se pueden seguir
         * ofreciendo.
         */
        calendarData =
            null;

        calendarWidget.innerHTML =
            '<p class="picker-loading">No se pudo cargar el calendario. <button type="button" class="picker-retry">REINTENTAR</button></p>';

        setHiddenValue(
            dateSelect,
            ''
        );

        return;
    }

    if (
        request !==
        calendarRequest
    ) {
        return;
    }

    calendarData =
        data;

    calendarLoadedAt =
        Date.now();


    /*
     * La duración pudo cambiar la disponibilidad
     * de la fecha/hora ya elegidas — si esa hora
     * ya no está disponible, se limpia. Se hace
     * ANTES de dibujar el calendario, para que el
     * día que se borró no quede marcado.
     */

    const currentDay =
        calendarData.days.find(
            (
                day
            ) =>
                day.date ===
                dateSelect?.value
        );

    if (
        !currentDay ||
        currentDay.status !==
            'available'
    ) {

        if (dateSelect?.value) {

            message(
                `${formatDateLong(dateSelect.value)} ya no tiene horarios para ${durationText(duration)}. Elegí otra fecha.`,
                'info'
            );
        }

        setHiddenValue(
            dateSelect,
            ''
        );
    }

    renderCalendar();

    makeTimes();
}


function durationText(hours) {

    const value =
        Number(hours) || 1;

    return `${value} ${value === 1 ? 'hora' : 'horas'}`;
}


function calendarDayLabel(
    day,
    index
) {

    if (index === 0) {
        return 'HOY';
    }

    if (index === 1) {
        return 'MAÑANA';
    }

    const [
        year,
        month,
        dayNumber
    ] =
        day.date
            .split('-')
            .map(Number);

    const asDate =
        new Date(
            Date.UTC(
                year,
                month - 1,
                dayNumber,
                12
            )
        );

    return new Intl.DateTimeFormat(
        'es-HN',
        { weekday: 'short', timeZone: 'UTC' }
    )
        .format(asDate)
        .replace('.', '')
        .toUpperCase();
}


/*
 * Por qué un día no se puede elegir. Antes todo día abierto sin horas era
 * "Completo", aunque no hubiera nada reservado: con 8 horas, por ejemplo,
 * todos los días de semana (abiertos 7 horas) salían completos.
 */
function unavailableTag(day) {

    if (day.status === 'closed') return 'Cerrado';
    if (day.reason === 'too_long') return 'No cabe';
    if (day.reason === 'past') return 'Sin horas';
    if (day.reason === 'blocked') return 'Cerrado';
    return 'Completo';
}


function unavailableTitle(day) {

    const duration =
        calendarData?.duration ||
        durationSelect?.value;

    if (day.status === 'closed') return 'Cerrado este día';
    if (day.reason === 'too_long') return `Ese día no alcanza para ${durationText(duration)}`;
    if (day.reason === 'past') return 'Ya no quedan horarios hoy';
    if (day.reason === 'blocked') return 'Ese día no estamos disponibles';
    return 'Todos los horarios están reservados';
}


function renderCalendar() {

    if (
        !calendarWidget ||
        !calendarData
    ) {
        return;
    }

    calendarWidget.innerHTML =
        '';

    calendarData.days.forEach(
        (
            day,
            index
        ) => {

            const [
                ,
                ,
                dayNumber
            ] =
                day.date
                    .split('-');

            const button =
                document.createElement(
                    'button'
                );

            button.type =
                'button';

            button.className =
                'calendar-day';

            button.dataset.date =
                day.date;

            button.setAttribute(
                'role',
                'option'
            );

            const isAvailable =
                day.status ===
                'available';

            if (!isAvailable) {

                button.classList.add(
                    'unavailable'
                );

                button.disabled =
                    true;

                button.title =
                    unavailableTitle(day);
            }

            const isSelected =
                day.date ===
                dateSelect?.value;

            if (isSelected) {

                button.classList.add(
                    'selected'
                );
            }

            button.setAttribute(
                'aria-selected',
                String(isSelected)
            );

            /*
             * Martes 50% y promociones del día (ver dayPromoTag()). Lo
             * marcamos en el calendario para que la oferta se vea al
             * elegir el día.
             */
            const promoTag =
                isAvailable
                    ? dayPromoTag(day.date)
                    : '';

            const showPromo =
                Boolean(promoTag);

            if (showPromo) {
                button.classList.add(
                    'promo'
                );
            }

            const statusText =
                !isAvailable
                    ? unavailableTitle(day).toLowerCase()
                    : showPromo
                        ? `promoción ${promoTag}`
                        : 'disponible';

            button.setAttribute(
                'aria-label',
                `${formatDateLong(day.date)}, ${statusText}`
            );

            const monthLabel =
                formatDateShort(day.date)
                    .split(' ')
                    .pop()
                    .toUpperCase();

            button.innerHTML = `
                <span class="calendar-day-weekday">${calendarDayLabel(day, index)}</span>
                <span class="calendar-day-number">${Number(dayNumber)}</span>
                <span class="calendar-day-month">${monthLabel}</span>
                ${!isAvailable
                    ? `<span class="calendar-day-tag">${unavailableTag(day)}</span>`
                    : showPromo
                        ? `<span class="calendar-day-tag calendar-day-tag--promo">${promoTag}</span>`
                        : ''}
            `;

            calendarWidget.appendChild(
                button
            );
        }
    );
}


calendarWidget
    ?.addEventListener(
        'click',

        (
            event
        ) => {

            if (event.target.closest('.picker-retry')) {
                refreshSchedule();
                return;
            }

            const button =
                event.target.closest(
                    '.calendar-day'
                );

            if (
                !button ||
                button.disabled
            ) {
                return;
            }

            renderCalendar
                .lastSelected =
                button.dataset.date;

            setHiddenValue(
                dateSelect,
                button.dataset.date
            );

            renderCalendar();
        }
    );



/* =========================================================
   TIME HELPERS
   ========================================================= */

function formatTime(
    hours,
    minutes = 0
) {

    // Mismo formato que los mensajes del servidor (lib/time.js).
    return formatHour(
        `${hours}:${minutes}`
    );
}
/* =========================================================
   CLOCK

   Renders the hour markers on the circular clock face from
   calendarData (see loadCalendar() above) — no network call here,
   this is a pure re-render for whichever date is currently selected.
   Hours the backend marked unavailable (already booked on every rig,
   or inside an admin lockdown) render disabled/greyed, matching the
   .simulator-card.unavailable treatment elsewhere on this page.
   ========================================================= */

function clockPosition(
    time,
    inner = false
) {

    const hour =
        Number(
            time.split(':')[0]
        ) % 12;

    /*
     * 12 arriba, avanza en sentido horario cada 30°
     * (como un reloj analógico real).
     */

    const angleRad =
        (
            hour * 30 -
            90
        ) *
        (Math.PI / 180);

    /*
     * Si el horario pasa de 12 horas, la misma posición del reloj
     * serviría para dos horas (10 a. m. y 10 p. m.) y una tapaba a la
     * otra: la segunda va en un anillo interior.
     */
    const radius =
        inner
            ? 24
            : 37;

    return {
        left:
            50 +
            radius *
            Math.cos(
                angleRad
            ),

        top:
            50 +
            radius *
            Math.sin(
                angleRad
            )
    };
}


function updateClockReadout() {

    if (!clockReadoutTime) {
        return;
    }

    if (!timeSelect?.value) {

        clockReadoutTime.textContent =
            '--:--';

        clockReadoutHint.textContent =
            dateSelect?.value
                ? 'Elegí una hora'
                : 'Elegí una fecha';

        return;
    }

    const [
        hh,
        mm
    ] =
        timeSelect.value
            .split(':')
            .map(Number);

    clockReadoutTime.textContent =
        formatTime(
            hh,
            mm
        );

    clockReadoutHint.textContent =
        'Hora seleccionada';
}


function renderClock(
    hours
) {

    if (!clockFace) {
        return;
    }

    clockFace
        .querySelectorAll(
            '.clock-hour'
        )
        .forEach(
            (
                el
            ) =>
                el.remove()
        );

    const usedPositions =
        new Set();

    hours.forEach(
        (
            hour
        ) => {

            const slot =
                Number(
                    hour.time.split(':')[0]
                ) % 12;

            const position =
                clockPosition(
                    hour.time,
                    usedPositions.has(slot)
                );

            usedPositions.add(
                slot
            );

            const button =
                document.createElement(
                    'button'
                );

            button.type =
                'button';

            button.className =
                'clock-hour';

            button.dataset.time =
                hour.time;

            button.style.left =
                `${position.left}%`;

            button.style.top =
                `${position.top}%`;

            button.setAttribute(
                'role',
                'option'
            );

            const [
                hh
            ] =
                hour.time
                    .split(':')
                    .map(Number);

            /*
             * El número solo (2, 3...) se leía como de la mañana:
             * cada hora lleva su "a. m." / "p. m." debajo.
             */
            const hourNumber =
                document.createElement(
                    'span'
                );

            hourNumber.className =
                'clock-hour-number';

            hourNumber.textContent =
                String(
                    hh % 12 ||
                    12
                );

            const hourPeriod =
                document.createElement(
                    'small'
                );

            hourPeriod.className =
                'clock-hour-period';

            hourPeriod.setAttribute(
                'aria-hidden',
                'true'
            );

            hourPeriod.textContent =
                hh < 12
                    ? 'am'
                    : 'pm';

            button.append(
                hourNumber,
                hourPeriod
            );

            if (!hour.available) {

                button.classList.add(
                    'unavailable'
                );

                button.disabled =
                    true;

                button.title =
                    'Ya reservado';
            }

            const isSelected =
                hour.time ===
                timeSelect?.value;

            if (isSelected) {

                button.classList.add(
                    'selected'
                );
            }

            button.setAttribute(
                'aria-selected',
                String(isSelected)
            );

            button.setAttribute(
                'aria-label',
                `${formatHour(hour.time)}${hour.available ? '' : ', ya reservado'}`
            );

            clockFace.appendChild(
                button
            );
        }
    );

    updateClockReadout();
}


clockFace
    ?.addEventListener(
        'click',

        (
            event
        ) => {

            const button =
                event.target.closest(
                    '.clock-hour'
                );

            if (
                !button ||
                button.disabled
            ) {
                return;
            }

            setHiddenValue(
                timeSelect,
                button.dataset.time
            );

            const day =
                calendarData?.days?.find(
                    (
                        d
                    ) =>
                        d.date ===
                        dateSelect?.value
                );

            if (day) {

                renderClock(
                    day.hours
                );
            }


            scrollToRigsIfHidden();
        }
    );


/*
 * En pantallas chicas el paso 02 queda fuera de la vista
 * después de escoger la hora: lo traemos a la vista para
 * que el usuario no tenga que buscarlo. Si ya se ve, no
 * movemos nada.
 */

function scrollToRigsIfHidden() {

    const section =
        grids.standard
            ?.closest(
                '.reservation-section'
            );


    if (!section) {
        return;
    }


    const top =
        section
            .getBoundingClientRect()
            .top;


    /*
     * Si el paso 02 ya está arriba en la pantalla, no se mueve nada;
     * si no, se sube para que se vean los simuladores.
     */
    if (
        top <
        window.innerHeight * 0.25
    ) {
        return;
    }


    const reduceMotion =
        window.matchMedia?.(
            '(prefers-reduced-motion: reduce)'
        ).matches;


    section.scrollIntoView({
        behavior:
            reduceMotion
                ? 'auto'
                : 'smooth',

        block:
            'start'
    });
}


/*
 * Re-render puro desde calendarData — no hace ningún
 * request. El fetch real pasa una sola vez en
 * loadCalendar(), disparado al cargar la página y
 * cuando cambia la duración.
 */

function makeTimes() {

    if (!clockFace) {
        return;
    }

    const day =
        calendarData?.days?.find(
            (
                d
            ) =>
                d.date ===
                dateSelect?.value
        );

    if (
        !dateSelect?.value ||
        !day
    ) {

        clockFace.classList.add(
            'is-empty'
        );

        clockFace
            .querySelectorAll(
                '.clock-hour'
            )
            .forEach(
                (
                    el
                ) =>
                    el.remove()
            );

        setHiddenValue(
            timeSelect,
            ''
        );

        updateClockReadout();

        return;
    }

    clockFace.classList.remove(
        'is-empty'
    );


    /*
     * Si la hora ya elegida dejó de estar
     * disponible (cambió la duración, o alguien
     * más reservó ese cupo), se limpia.
     */

    const stillAvailable =
        day.hours.some(
            (
                hour
            ) =>
                hour.time ===
                    timeSelect?.value &&
                hour.available
        );

    if (
        timeSelect?.value &&
        !stillAvailable
    ) {

        // Sin aviso, la hora desaparecía sola al pedir más horas.
        message(
            `A las ${formatHour(timeSelect.value)} no hay lugar para ${durationText(durationSelect?.value)}. Elegí otra hora.`,
            'info'
        );


        setHiddenValue(
            timeSelect,
            ''
        );
    }

    renderClock(
        day.hours
    );
}


/* =========================================================
   DURATIONS
   ========================================================= */

function makeDurations() {
    if (!durationSelect || !appConfig) return;

    setDurationLimits(
        Number(appConfig.minDurationHours) || 1,
        Number(appConfig.maxDurationHours) || 8
    );
}


/* =========================================================
   CONFIG
   ========================================================= */

async function loadConfig() {

    // Trae todas las promociones activas; cada día se filtra acá.
    const endpoint =
        '/api/reservations/config';


    const data =
        await api(
            endpoint,
            { auth: false }
        );


    if (!data?.config) {

        throw new Error(
            'El servidor no devolvió la configuración de reservas.'
        );
    }


    appConfig =
        data.config;


    rigs =
        Array.isArray(
            data.rigs
        )
            ? data.rigs
            : [];


    promos =
        Array.isArray(
            data.promotions
        )
            ? data.promotions
            : [];


    // Las etiquetas de promo del calendario dependen de esto.
    if (calendarData) {
        renderCalendar();
    }


    /*
     * Primero duración porque makeTimes()
     * necesita saber cuántas horas pidió.
     */

    makeDurations();


    /*
     * Ahora sí consultamos horarios reales.
     */

    await makeTimes();


    /*
     * Hasta que el usuario escoja una hora,
     * mostramos los rigs activos.
     */

    holdSelection();

    renderAllOpen();


    console.log(
        '[RESERVAS] Configuración cargada:',
        {
            config:
                appConfig,

            rigs:
                rigs.length,

            promotions:
                promos.length
        }
    );
}


/* =========================================================
   SIMULATOR CARD
   ========================================================= */

function card(
    rig
) {

    const button =
        document.createElement(
            'button'
        );


    button.type =
        'button';


    button.className =
        'simulator-card';


    button.disabled =
        !rig.available;


    button.dataset.id =
        rig.id;


    const rigNumber =
        rig.order ??
        rig.number ??
        '';


    const rigName =
        rig.name ||
        `Simulador ${rigNumber}`;


    /*
     * rig.name y rig.type vienen de Firestore (los edita el panel
     * admin), así que se escriben con textContent y nunca como HTML.
     */
    const check =
        document.createElement(
            'span'
        );

    check.className =
        'simulator-check';

    check.textContent =
        '✓';


    const wheelImg =
        document.createElement(
            'img'
        );

    wheelImg.className =
        'simulator-wheel';

    wheelImg.src =
        WHEELS[rig.type] || WHEELS.standard;

    wheelImg.alt =
        '';


    const info =
        document.createElement(
            'span'
        );

    info.className =
        'simulator-card-info';


    const typeLabel =
        document.createElement(
            'small'
        );

    typeLabel.textContent =
        rig.available
            ? String(
                rig.type || ''
            ).toUpperCase()
            : 'OCUPADO';


    const nameLabel =
        document.createElement(
            'strong'
        );

    /*
     * En el teléfono la tarjeta es angosta y "SIMULADOR 1" se cortaba en
     * "SIMULAD". El tipo ya va arriba (STANDARD / PREMIUM), así que ahí
     * se muestra solo el número; en pantallas anchas, el nombre entero.
     */
    const fullName =
        String(
            rigName
        ).toUpperCase();

    const shortMatch =
        fullName.match(
            /^(?:SIMULADOR|STANDARD|PREMIUM|RIG)\s*#?\s*(\d+)$/
        );

    const fullSpan =
        document.createElement(
            'span'
        );

    fullSpan.className =
        'rig-name-full';

    fullSpan.textContent =
        fullName;

    nameLabel.append(
        fullSpan
    );

    if (
        shortMatch
    ) {

        const shortSpan =
            document.createElement(
                'span'
            );

        shortSpan.className =
            'rig-name-short';

        shortSpan.setAttribute(
            'aria-hidden',
            'true'
        );

        shortSpan.textContent =
            shortMatch[1];

        nameLabel.classList.add(
            'has-short-name'
        );

        nameLabel.append(
            shortSpan
        );
    }

    button.title =
        String(
            rigName
        );


    info.append(
        typeLabel,
        nameLabel
    );

    button.append(
        check,
        wheelImg,
        info
    );


    /*
     * .unavailable (css/reservas.css) quita el efecto hover en
     * los rigs ocupados; la etiqueta dice OCUPADO en vez del tipo.
     */
    button.classList.toggle(
        'unavailable',
        !rig.available
    );


    const isSelected =
        selected.has(
            rig.id
        ) &&
        rig.available;


    button.classList.toggle(
        'selected',
        isSelected
    );


    button.setAttribute(
        'aria-pressed',
        String(
            isSelected
        )
    );


    button.addEventListener(
        'click',
        () => {

            if (
                !rig.available
            ) {

                return;
            }


            if (
                selected.has(
                    rig.id
                )
            ) {

                selected.delete(
                    rig.id
                );

            } else {

                selected.set(
                    rig.id,
                    rig
                );
            }


            button.classList.toggle(
                'selected',
                selected.has(
                    rig.id
                )
            );


            button.setAttribute(
                'aria-pressed',
                String(
                    selected.has(
                        rig.id
                    )
                )
            );


            summary();
        }
    );


    return button;
}


/* =========================================================
   RENDER RIGS
   ========================================================= */

function render(
    list = []
) {

    const safeList =
        Array.isArray(
            list
        )
            ? list
            : [];


    /*
     * Sumamos el total a partir de lo que realmente se muestra en cada
     * grupo (no filtrando safeList por separado), para que el contador
     * de arriba nunca pueda quedar desincronizado de lo que el cliente
     * ve: un rig cuyo `type` no sea 'standard' ni 'premium' (y por lo
     * tanto no aparece en ningún grid) tampoco suma al total.
     */

    let totalAvailable =
        0;


    for (
        const type
        of [
            'standard',
            'premium'
        ]
    ) {

        const grid =
            grids[type];


        if (!grid) {
            continue;
        }


        grid.innerHTML =
            '';


        const typeRigs =
            safeList.filter(
                (
                    rig
                ) =>
                    rig.type ===
                    type
            );


        typeRigs.forEach(
            (
                rig
            ) => {

                grid.appendChild(
                    card(
                        rig
                    )
                );
            }
        );


        const available =
            typeRigs.filter(
                (
                    rig
                ) =>
                    rig.available
            ).length;


        if (
            counts[type]
        ) {

            counts[type]
                .textContent =
                `${available} ${available === 1 ? 'DISPONIBLE' : 'DISPONIBLES'}`;
        }


        totalAvailable +=
            available;
    }


    setText(
        'availableCount',
        totalAvailable
    );

    setText(
        'availableCountLabel',
        totalAvailable === 1
            ? 'DISPONIBLE'
            : 'DISPONIBLES'
    );


    summary();
}


/* =========================================================
   KEEP SELECTION ACROSS CHANGES
   ========================================================= */

function holdSelection() {

    for (
        const id
        of selected.keys()
    ) {

        heldRigIds.add(
            id
        );
    }


    selected.clear();
}


/*
 * Vuelve a marcar los rigs guardados que sigan libres en
 * `list`. Devuelve los nombres de los que ya no lo están.
 */

function restoreHeldSelection(
    list
) {

    const dropped =
        [];


    for (
        const id
        of heldRigIds
    ) {

        const rig =
            list.find(
                (
                    item
                ) =>
                    item.id ===
                    id
            );


        if (
            rig?.available
        ) {

            selected.set(
                id,
                rig
            );

        } else {

            dropped.push(
                rig?.name ||
                id
            );
        }
    }


    heldRigIds.clear();


    return dropped;
}


/*
 * Sin fecha/hora todavía: mostramos todos los rigs como
 * libres, con los que el usuario ya había elegido marcados.
 */

function renderAllOpen() {

    const list =
        rigs.map(
            (
                rig
            ) => ({
                ...rig,
                available:
                    true
            })
        );


    restoreHeldSelection(
        list
    );


    render(
        list
    );
}


function resetReceipt() {

    const input =
        $('paymentReceipt');


    if (input) {

        input.value =
            '';
    }


    $('receiptUpload')
        ?.classList
        .remove(
            'has-file'
        );


    setText(
        'receiptFileName',
        'SUBÍ TU COMPROBANTE'
    );
}


/* =========================================================
   AVAILABILITY
   ========================================================= */

/*
 * Muestra los simuladores para la fecha/hora/duración actuales: libres
 * según la API si ya hay hora, o todos libres si todavía no.
 */

async function refreshRigs() {

    if (
        dateSelect?.value &&
        timeSelect?.value &&
        durationSelect?.value
    ) {

        await availability();

        return;
    }


    // Cualquier respuesta de disponibilidad que siga en camino ya no vale.
    availabilityRequest++;

    loadingAvailability =
        false;

    holdSelection();

    renderAllOpen();

    summary();
}


async function availability() {

    /*
     * Antes, si ya había una consulta en camino, esta se ignoraba (y
     * holdSelection() ya había vaciado la selección): cambiar la hora
     * rápido dejaba los simuladores de la hora anterior. Ahora cada
     * consulta lleva un número y solo la última pinta el resultado.
     */
    const request =
        ++availabilityRequest;


    holdSelection();


    /*
     * Todavía falta fecha/hora/duración.
     */

    if (
        !dateSelect?.value ||
        !timeSelect?.value ||
        !durationSelect?.value
    ) {

        loadingAvailability =
            false;

        renderAllOpen();


        return;
    }


    loadingAvailability =
        true;


    try {

        message(
            ''
        );


        const params =
            new URLSearchParams({
                date:
                    dateSelect.value,

                time:
                    timeSelect.value,

                duration:
                    durationSelect.value
            });


        console.log(
            '[RESERVAS] Consultando disponibilidad:',
            params.toString()
        );


        const data =
            await api(
                `/api/reservations/availability?${params.toString()}`
            );


        if (
            request !==
            availabilityRequest
        ) {

            return;
        }


        const list =
            Array.isArray(
                data.rigs
            )
                ? data.rigs
                : [];


        const dropped =
            restoreHeldSelection(
                list
            );


        render(
            list
        );


        if (
            dropped.length
        ) {

            message(
                dropped.length === 1
                    ? `${dropped[0]} no está libre en ese horario. Elegí otro simulador.`
                    : `${dropped.join(', ')} no están libres en ese horario. Elegí otros simuladores.`,
                'info'
            );
        }


    } catch (
        error
    ) {

        if (
            request !==
            availabilityRequest
        ) {

            return;
        }


        console.error(
            '[RESERVAS] Error de disponibilidad:',
            error
        );


        message(
            error.message,
            'error'
        );


        /*
         * Si falla backend no permitimos
         * seleccionar rigs.
         */

        render(
            rigs.map(
                (
                    rig
                ) => ({
                    ...rig,
                    available:
                        false
                })
            )
        );


    } finally {

        if (
            request ===
            availabilityRequest
        ) {

            loadingAvailability =
                false;


            summary();
        }
    }
}
/* =========================================================
   KEEP THE HOURS UP TO DATE
   ========================================================= */

/* Vuelve a pedir horas y simuladores; lo elegido se queda si sigue libre. */
async function refreshSchedule() {
    holdSelection();
    await loadCalendar({ fresh: true });
    await refreshRigs();
}

// Una reserva o un pago que falló suele ser porque alguien tomó el lugar.
document.addEventListener('reservation:refresh', refreshSchedule);

/*
 * Al volver a la pestaña después de un rato: las horas que ya pasaron, y las
 * que reservó otro, seguían ofreciéndose. Nunca en medio de un pago: el
 * propio pago tiene apartados los simuladores y saldrían ocupados.
 */
const SCHEDULE_OLD_MS = 3 * 60_000;

document.addEventListener('visibilitychange', () => {
    if (document.hidden || !calendarLoadedAt) return;
    if (Date.now() - calendarLoadedAt < SCHEDULE_OLD_MS) return;
    if (form?.dataset.paying || submitButton?.hasAttribute('aria-busy')) return;
    refreshSchedule();
});


/* =========================================================
   LOCAL PRICE PREVIEW

   Mismo cálculo que cobra el servidor (lib/pricing-engine.js): una sola
   oferta, la que más ahorra — martes, una promoción del día (o la del
   código que escribió el cliente) o la membresía. Solo es una vista
   previa: el servidor recalcula el precio al reservar.
   ========================================================= */

function pricingInput() {
    const tier =
        memberStatus?.active ? memberStatus.tier : null;

    const perks =
        perksFor(tier);

    const used =
        perks
            ? Number(memberStatus.freeHoursUsed?.[monthOf(dateSelect?.value)] || 0)
            : 0;

    return {
        rigs: [...selected.values()],
        duration: Number(durationSelect?.value || 1),
        date: dateSelect?.value || '',
        time: timeSelect?.value || '',
        prices: appConfig?.prices,
        promotions: codePromo ? [...promos, codePromo] : promos,
        code: codePromo?.code || null,
        tuesday: appConfig?.tuesdayPromotion !== false,
        membership: perks
            ? { tier, freeHoursLeft: Math.max(0, perks.freeHoursPerMonth - used) }
            : null
    };
}

function localPricing() {
    return priceBooking(pricingInput());
}

/* Lo que dice la línea de descuento del resumen. */
function dealLabel(pricing) {
    const deal = pricing.appliedDeal;

    if (!deal) return 'Descuento';

    if (deal.kind === 'membership') {
        return `Membresía ${pricing.membershipTier.toUpperCase()}` +
            (pricing.membershipFreeHours ? ` · ${pricing.membershipFreeHours} h gratis` : '') +
            (pricing.membershipDiscount ? ` · ${pricing.membershipDiscountPercent}%` : '');
    }

    return deal.code ? `${deal.name} (${deal.code})` : deal.name;
}

/* Promociones (sin código) que corren ese día. */
function promosOn(date) {
    return promos.filter((promo) => promoRunsOn(promo, date));
}

/* Etiqueta corta del día en el calendario: "50% OFF", "40% OFF", "PROMO" o ''. */
function dayPromoTag(date) {
    const list = promosOn(date);
    const tuesday = appConfig?.tuesdayPromotion !== false && weekdayOf(date) === 2;
    const best = Math.max(tuesday ? 50 : 0, ...list.filter((p) => p.kind === 'percent').map((p) => p.value));

    if (best > 0) return `${best}% OFF`;
    return list.length ? 'PROMO' : '';
}



/* =========================================================
   CÓDIGO PROMOCIONAL
   ========================================================= */

function setCodeStatus(text, kind) {
    const status = $('promoCodeStatus');
    if (!status) return;
    status.textContent = text || '';
    status.dataset.kind = kind || '';
    status.hidden = !text;
}

async function applyPromoCode() {
    const input = $('promoCodeInput');
    const typed = String(input?.value || '').trim();

    if (!typed) {
        codePromo = null;
        input.dataset.applied = '';
        setCodeStatus('');
        summary();
        return;
    }

    const button = $('promoCodeApply');
    if (button) button.disabled = true;

    try {
        const data = await api(
            `/api/reservations/config?code=${encodeURIComponent(typed)}`,
            { auth: false }
        );

        if (!data.codePromo) {
            codePromo = null;
            input.dataset.applied = '';
            setCodeStatus(data.codeError || 'Ese código no existe.', 'error');
        } else {
            codePromo = data.codePromo;
            input.value = codePromo.code;
            input.dataset.applied = codePromo.code;
            setCodeStatus(`${codePromo.name}: ${describePromo(codePromo)}`, 'ok');
        }
    } catch (error) {
        console.error('[RESERVAS] No se pudo revisar el código:', error);
        setCodeStatus('No pudimos revisar el código. Probá de nuevo.', 'error');
    } finally {
        if (button) button.disabled = false;
        summary();
    }
}

$('promoCodeApply')
    ?.addEventListener('click', applyPromoCode);

$('promoCodeInput')
    ?.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            applyPromoCode();
        }
    });

// Si cambian el texto después de aplicarlo, el código deja de valer
// hasta que lo vuelvan a aplicar.
$('promoCodeInput')
    ?.addEventListener('input', () => {
        if (codePromo) {
            codePromo = null;
            $('promoCodeInput').dataset.applied = '';
            setCodeStatus('');
            summary();
        }
    });


function localPrice() {

    return localPricing().total;
}

/* =========================================================
   SUMMARY
   ========================================================= */

function summary() {

    const values =
        [
            ...selected.values()
        ];


    const standard =
        values.filter(
            (
                rig
            ) =>
                rig.type ===
                'standard'
        ).length;


    const premium =
        values.filter(
            (
                rig
            ) =>
                rig.type ===
                'premium'
        ).length;


    const hours =
        Number(
            durationSelect?.value ||
            1
        );


    setText(
        'summaryStandard',
        standard
    );


    setText(
        'summaryPremium',
        premium
    );

    /*
     * Cada tipo aparece solo si se eligió alguno; sin ninguno, una sola
     * línea que pide elegir (antes decía "Standard 0").
     */
    const premiumLine =
        $('summaryPremiumLine');

    if (premiumLine) {
        premiumLine.hidden =
            premium === 0;
    }

    const standardLine =
        $('summaryStandardLine');

    if (standardLine) {
        standardLine.hidden =
            standard === 0;
    }

    const noRigsLine =
        $('summaryNoRigsLine');

    if (noRigsLine) {
        noRigsLine.hidden =
            standard + premium > 0;
    }


    setText(
        'summaryDuration',

        `${hours} ${
            hours === 1
                ? 'hora'
                : 'horas'
        }`
    );

    setText(
        'summaryDate',
        dateSelect?.value
            ? formatDateLong(dateSelect.value)
            : '—'
    );

    setText(
        'summaryTime',
        timeSelect?.value
            ? formatHour(timeSelect.value)
            : '—'
    );


    const pricing =
        localPricing();

    const discountLine =
        $('summaryDiscountLine');

    if (discountLine) {

        discountLine.hidden =
            !(pricing.discount > 0);

        setText(
            'summaryDiscountLabel',
            dealLabel(pricing)
        );

        setText(
            'summaryDiscount',
            `− ${money(pricing.discount)}`
        );
    }

    setText(
        'reservationTotal',
        // Sin simuladores elegidos el total es 0, pero no es "gratis".
        pricing.base > 0
            ? totalLabel(pricing.total)
            : money(0)
    );

    updatePaymentAccess();

    /*
     * js/paypal-checkout.js muestra el mismo total junto al botón de
     * PayPal. Antes solo se actualizaba al cambiar fecha/hora o al tocar
     * un simulador, antes de que llegara la disponibilidad nueva, y se
     * quedaba con el total viejo.
     */
    document.dispatchEvent(
        new CustomEvent(
            'reservation:summary',
            {
                detail: {
                    total: pricing.total,
                    base: pricing.base
                }
            }
        )
    );

    if (
        submitButton
    ) {

        /*
         * FIX:
         *
         * Antes el botón quedaba disabled cuando
         * !currentUser, y un <button disabled> NUNCA
         * dispara el evento "submit" del formulario.
         *
         * Eso significaba que un usuario sin sesión
         * no podía ni siquiera hacer click para
         * enterarse de que necesitaba loguearse: el
         * navegador ignoraba el click por completo.
         *
         * Ahora: si NO hay sesión, el botón se queda
         * habilitado (para que el submit handler pueda
         * atraparlo y mostrar el modal de login). Si SÍ
         * hay sesión, aplicamos las validaciones de
         * siempre (fecha, hora, duración, rig, etc).
         */

        submitButton.disabled =
            !currentUser

                ? false

                : !(
                    dateSelect
                        ?.value &&

                    timeSelect
                        ?.value &&

                    durationSelect
                        ?.value &&

                    selected.size >
                    0 &&

                    !loadingAvailability
                );
    }
}

async function loadPaymentAccess() {


    paymentAccess.transferencia =
        true;

    paymentAccess.paypal =
        true;

    paymentAccess.efectivo =
        false;

    memberStatus =
        null;


    if (!currentUser) {

        updatePaymentAccess();

        summary();

        return;
    }


    try {

        const data =
            await api(
                '/api/subscription/status'
            );


        paymentAccess.efectivo =
            data?.active === true;

        memberStatus =
            data || null;


    } catch (error) {

        console.error(
            '[RESERVAS] No se pudo verificar membresía:',
            error
        );

        paymentAccess.efectivo =
            false;
    }


    updatePaymentAccess();

    // El precio de miembro depende de la membresía recién leída.
    summary();
}
/* =========================================================
   USER PROFILE
   ========================================================= */

async function profile(
    user
) {

    if (!user) {

        currentProfile =
            null;


        return;
    }


    try {

        const { db, doc, getDoc } =
            await import('../firebase-db.js');

        const snapshot =
            await getDoc(
                doc(
                    db,
                    'users',
                    user.uid
                )
            );


        const firestoreProfile =
            snapshot.exists()
                ? snapshot.data()
                : {};


        currentProfile = {

            name:
                firestoreProfile
                    .name ||

                user.displayName ||

                '',


            email:
                firestoreProfile
                    .email ||

                user.email ||

                '',


            phoneNumber:
                normalizePhone(
                    firestoreProfile
                        .phone ||

                    firestoreProfile
                        .phoneNumber ||

                    ''
                )
        };


        console.log(
            '[RESERVAS] Perfil cargado:',
            {
                name:
                    currentProfile.name,

                email:
                    currentProfile.email,

                phoneNumber:
                    currentProfile
                        .phoneNumber
                        ? 'CARGADO'
                        : 'NO DISPONIBLE'
            }
        );


    } catch (
        error
    ) {

        console.error(
            '[RESERVAS] No se pudo cargar el perfil:',
            error
        );


        currentProfile = {

            name:
                user.displayName ||
                '',


            email:
                user.email ||
                '',


            phoneNumber:
                ''
        };
    }
}


/* =========================================================
   AUTH
   ========================================================= */

onAuthStateChanged(
    auth,

    async (
        user
    ) => {

        currentUser =
            user;


        if (user) {

            console.log(
                '[RESERVAS] Usuario autenticado:',
                user.uid
            );


            await profile(
                user
            );


            message(
                ''
            );


            /*
             * Si el modal de "iniciá sesión" estaba
             * abierto (porque el usuario intentó
             * reservar sin sesión), lo cerramos ahora
             * que ya inició sesión.
             */

            closeLoginRequiredModal();


            loginRequiredShown =
                false;


            /*
             * Revisamos el acceso a "efectivo"
             * (depende de si tiene membresía activa).
             */

            await loadPaymentAccess();


        } else {

            console.log(
                '[RESERVAS] Usuario no autenticado.'
            );


            currentProfile =
                null;


            message(
                'Iniciá sesión para hacer una reserva.',
                'error'
            );


            updatePaymentAccess();


            /*
             * FIX: mostrar el modal de "iniciá sesión"
             * INMEDIATAMENTE al detectar que no hay
             * sesión, sin esperar a que el usuario
             * intente enviar el formulario.
             *
             * Solo lo mostramos una vez por carga de
             * página (loginRequiredShown) para no
             * volver a abrirlo si Firebase dispara este
             * callback más de una vez mientras se
             * confirma que no hay sesión.
             */

            if (
                !loginRequiredShown
            ) {

                loginRequiredShown =
                    true;


                openLoginRequiredModal();
            }
        }


        summary();
    }
);


/* =========================================================
   DATE CHANGE
   ========================================================= */

dateSelect
    ?.addEventListener(
        'change',

        async () => {

            /*
             * Antes esto volvía a llamar loadConfig() en cada clic: otra
             * petición a la API que además reconstruía el select de
             * duración y lo regresaba a "1 hora". La config y las
             * promociones ya están cargadas y el calendario ya trae las
             * horas de cada día, así que basta con redibujar el reloj.
             */

            makeTimes();


            /*
             * Si la hora elegida también existe el día nuevo, se queda
             * puesta (makeTimes no la borra) y su 'change' no se
             * dispara: hay que volver a consultar qué simuladores
             * están libres ESE día, o se mostraban todos libres.
             */

            await refreshRigs();
        }
    );


/* =========================================================
   TIME CHANGE
   ========================================================= */

timeSelect
    ?.addEventListener(
        'change',

        async () => {

            await refreshRigs();
        }
    );


/* =========================================================
   DURATION CHANGE

   Mientras se arrastra solo cambia el número (js/duration-slider.js);
   las horas libres se piden al soltar ('change').
   ========================================================= */

durationSelect
    ?.addEventListener(
        'change',

        async () => {

            holdSelection();


            /*
             * IMPORTANTE:
             *
             * Una hora puede servir para
             * una reserva de 1 hora pero
             * no para una de 3 horas, y un
             * día completo para 1 hora puede
             * no tener espacio para 3 —
             * por eso recargamos el calendario
             * entero, no solo el reloj.
             */

            // La duración del resumen cambia ya, sin esperar al calendario.
            summary();

            await loadCalendar();


            /*
             * Si la hora sigue sirviendo con la nueva duración se queda
             * puesta, pero los simuladores libres cambian (una reserva
             * de 5 horas choca con más reservas que una de 1): se
             * vuelven a consultar. Sin hora, se muestran todos libres.
             */

            await refreshRigs();
        }
    );


/* =========================================================
   PAYMENT METHOD
   ========================================================= */

document
    .querySelectorAll(
        'input[name="payment"]'
    )
    .forEach(
        (
            input
        ) => {

            input.addEventListener(
                'change',

                () => {

                    const proofBlock =
                        $('proofBlock');


                    if (
                        !proofBlock
                    ) {

                        return;
                    }


                    const payment =
                        document.querySelector(
                            'input[name="payment"]:checked'
                        )?.value;
if (
    payment === 'efectivo' &&
    !cashAllowed()
) {

    message(
        'El pago en efectivo está disponible únicamente para miembros con una suscripción activa.',
        'error'
    );

    return;
}

                    proofBlock.hidden =
                        payment !==
                        'transferencia';
                }
            );
        }
    );

/* Una reserva que quedó en L 0 (p. ej. un código del 100%). */
function isFreeBooking() {
    const { base, total } = localPricing();
    return base > 0 && total <= 0;
}

/* EFECTIVO: para miembros, o para confirmar una reserva sin costo. */
function cashAllowed() {
    return paymentAccess.efectivo === true || isFreeBooking();
}

/*
 * L 0: no hay método que elegir. Se ocultan las tarjetas de pago y queda
 * EFECTIVO marcado (lo que pide el servidor para una reserva sin costo). Si
 * deja de ser gratis, vuelve el método que había. Antes nadie podía
 * confirmarla: el EFECTIVO aparecía escondido entre los otros métodos y con
 * TARJETA o TRANSFERENCIA el servidor la rechazaba.
 */
let methodBeforeFree = null;

function pickPayment(value) {
    const input = document.querySelector(`input[name="payment"][value="${value}"]`);
    const current = document.querySelector('input[name="payment"]:checked');
    const target = input || current;
    if (!target) return;
    target.checked = Boolean(input);
    target.dispatchEvent(new Event('change', { bubbles: true }));
}

function syncFreeBooking() {
    const free = isFreeBooking();
    const freePanel = $('freePanel');
    const options = $('paymentOptions');
    if (freePanel) freePanel.hidden = !free;
    if (options) options.hidden = free;

    if (free && methodBeforeFree === null) {
        methodBeforeFree = document.querySelector('input[name="payment"]:checked')?.value || '';
        pickPayment('efectivo');
    } else if (!free && methodBeforeFree !== null) {
        const before = methodBeforeFree;
        methodBeforeFree = null;
        if (before !== 'efectivo' || cashAllowed()) pickPayment(before);
    }
}

function updatePaymentAccess() {

    const cashOption =
        document.getElementById(
            'cashPaymentOption'
        );

    const cashInput =
        document.getElementById(
            'cashPaymentInput'
        );


    if (
        !cashOption ||
        !cashInput
    ) {
        return;
    }


    const cashEnabled =
        cashAllowed();


    cashInput.disabled =
        !cashEnabled;

    // Dejó de ser gratis: EFECTIVO no puede quedar elegido.
    if (!cashEnabled && cashInput.checked) {
        cashInput.checked = false;
        cashInput.dispatchEvent(new Event('change', { bubbles: true }));
    }

    // Con las membresías en pausa, solo la ven quienes ya son miembros.
    cashOption.hidden =
        !cashEnabled && !MEMBERSHIPS_OPEN;


    cashOption.classList.toggle(
        'payment-option-disabled',
        !cashEnabled
    );


    cashOption.setAttribute(
        'aria-disabled',
        String(
            !cashEnabled
        )
    );


    const badge =
        cashOption.querySelector(
            '.payment-coming-soon'
        );


    const description =
        cashOption.querySelector(
            'small'
        );


    if (cashEnabled) {

        if (badge) {
            badge.hidden = true;
        }


        if (description) {

            description.textContent =
                isFreeBooking()
                    ? 'Tu reserva no tiene costo'
                    : 'Pagá al llegar a Inercia';
        }

    } else {

        if (badge) {
            badge.hidden = false;
        }


        if (description) {

            description.textContent =
                'Disponible con membresía';
        }
    }

    syncFreeBooking();
}

form
    ?.addEventListener(
        'submit',

        async (
            event
        ) => {

            event.preventDefault();


            /* =====================================================
               USER

               FIX: si no hay sesión iniciada, además del
               mensaje inline, mostramos el modal de
               "iniciá sesión" (createLoginRequiredModal /
               openLoginRequiredModal), que se había perdido
               en un revert anterior.
               ===================================================== */

            if (
                !currentUser
            ) {

                message(
                    'Iniciá sesión para continuar.',
                    'error'
                );


                openLoginRequiredModal();


                return;
            }


            /* =====================================================
               DATE / TIME
               ===================================================== */

            if (
                !dateSelect?.value ||
                !timeSelect?.value ||
                !durationSelect?.value
            ) {

                message(
                    'Seleccioná fecha, hora y duración.',
                    'error'
                );


                return;
            }


            /* =====================================================
               RIG
               ===================================================== */

            if (
                selected.size ===
                0
            ) {

                message(
                    'Seleccioná al menos un simulador.',
                    'error'
                );


                return;
            }


            /* =====================================================
               PAYMENT
               ===================================================== */

            const payment =
                document.querySelector(
                    'input[name="payment"]:checked'
                )?.value;


            if (
                !payment
            ) {

                message(
                    'Seleccioná un método de pago.',
                    'error'
                );


                return;
            }


            /*
             * PayPal utiliza su propio botón.
             */

            if (
                payment ===
                'paypal'
            ) {

                message(
                    'Para pagar con PayPal, usá el botón de PayPal que aparece en Método de pago.',
                    'error'
                );


                return;
            }


            if (
                submitButton
            ) {

                submitButton.disabled =
                    true;

                submitButton.textContent =
                    'ENVIANDO…';

                submitButton.setAttribute(
                    'aria-busy',
                    'true'
                );
            }


            message(
                'Procesando reserva…'
            );


            /*
             * Guardamos el resultado de la reserva
             * (si se creó) FUERA del try/catch de
             * arriba para que un fallo del alert()
             * jamás pueda pisar el flujo de éxito.
             */

            let reservationSucceeded =
                false;


            let successMessage =
                '';

            // Fecha y hora reservadas, para los enlaces del calendario.
            let bookedSlot =
                null;


            try {

                /* =================================================
                   CUSTOMER
                   ================================================= */

                /*
                 * Al registrarse, Firebase avisa que hay sesión antes de que
                 * js/auth.js termine de guardar el nombre y el teléfono, así
                 * que el perfil leído en ese momento está incompleto: se
                 * vuelve a leer. Va antes de subir el comprobante.
                 */
                if (
                    !currentProfile?.name ||
                    !currentProfile?.phoneNumber
                ) {
                    await profile(currentUser);
                }

                // Una cuenta vieja o de Google sin nombre o teléfono: se
                // piden acá mismo en vez de rechazar la reserva.
                if (
                    !currentProfile?.name ||
                    !currentProfile?.phoneNumber
                ) {
                    if (await ensureContact(currentUser, { force: true })) {
                        await profile(currentUser);
                    }
                }

                if (
                    !currentProfile
                ) {

                    throw new Error(
                        'No se pudieron cargar los datos de tu cuenta.'
                    );
                }


                if (
                    !currentProfile.name
                ) {

                    throw new Error(
                        'Tu cuenta no tiene un nombre registrado.'
                    );
                }


                if (
                    !currentProfile.email
                ) {

                    throw new Error(
                        'Tu cuenta no tiene un correo registrado.'
                    );
                }


                if (
                    !currentProfile
                        .phoneNumber
                ) {

                    throw new Error(
                        'Tu cuenta no tiene un número de teléfono registrado.'
                    );
                }


                let proofPath =
                    null;


                if (
                    payment ===
                    'transferencia'
                ) {

                    const proofInput =
                        $('paymentReceipt');


                    if (
                        !proofInput
                    ) {

                        throw new Error(
                            'No se encontró el campo para subir el comprobante.'
                        );
                    }


                    const file =
                        proofInput
                            .files?.[0];


                    if (
                        !file
                    ) {

                        throw new Error(
                            'Subí el comprobante de transferencia.'
                        );
                    }


                    if (
                        file.size >
                        5 *
                        1024 *
                        1024
                    ) {

                        throw new Error(
                            'El comprobante no puede pesar más de 5 MB.'
                        );
                    }


                    const allowedTypes = [
                        'image/jpeg',
                        'image/png',
                        'application/pdf'
                    ];


                    if (
                        !allowedTypes
                            .includes(
                                file.type
                            )
                    ) {

                        throw new Error(
                            'El comprobante debe ser JPG, PNG o PDF.'
                        );
                    }


                    const safeName =
                        file.name
                            .replace(
                                /[^a-zA-Z0-9._-]/g,
                                '_'
                            );


                    proofPath =
                        `reservation-proofs/${currentUser.uid}/${crypto.randomUUID()}-${safeName}`;


                    console.log(
                        '[RESERVAS] Subiendo comprobante...'
                    );


                    const { getStorage, ref, uploadBytes } =
                        await loadStorage();

                    await uploadBytes(
                        ref(
                            getStorage(auth.app),
                            proofPath
                        ),

                        file,

                        {
                            contentType:
                                file.type
                        }
                    );


                    console.log(
                        '[RESERVAS] Comprobante subido:',
                        proofPath
                    );
                }


                const customer = {

                    name:
                        currentProfile
                            .name,


                    email:
                        currentProfile
                            .email,


                    phoneNumber:
                        currentProfile
                            .phoneNumber
                };


                /* =================================================
                   REQUEST BODY
                   ================================================= */

                const body = {

                    date:
                        dateSelect
                            .value,


                    time:
                        timeSelect
                            .value,


                    duration:
                        Number(
                            durationSelect
                                .value
                        ),


                    rigIds:
                        [
                            ...selected.keys()
                        ],


                    promoCode:
                        codePromo?.code || '',


                    payment,


                    proofPath,


                    customer
                };


                console.log(
                    '[RESERVAS] Creando reserva:',
                    {
                        ...body,

                        proofPath:
                            proofPath
                                ? '[COMPROBANTE]'
                                : null
                    }
                );


                /* =================================================
                   CREATE
                   ================================================= */

                const response =
                    await api(
                        '/api/reservations/create',

                        {
                            method:
                                'POST',

                            body:
                                JSON.stringify(
                                    body
                                )
                        }
                    );


                /* =================================================
                   SUCCESS
                   ================================================= */

                const code =
                    response.code ||

                    response
                        .reservationCode ||

                    'CREADA';


                bookedSlot = {
                    date: body.date,
                    time: body.time,
                    duration: body.duration,
                    code: response.code || response.reservationCode || ''
                };


                const total =
                    response
                        .pricing
                        ?.total ??

                    response
                        .total ??

                    localPrice();


                successMessage =
    payment === 'transferencia'
        ? (
            `Reserva ${code} creada correctamente.\n\n` +
            `Estado: PENDIENTE\n` +
            `Total: ${totalLabel(total)}\n\n` +
            `Te notificaremos por WhatsApp cuando sea aprobada.`
        )
        : (
            `Reserva ${code} creada correctamente.\n\n` +
            `Estado: PENDIENTE\n` +
            `Total: ${totalLabel(total)}` +
            `${Number(total) > 0 ? ' (pagás al llegar)' : ''}\n\n` +
            `Te notificaremos por WhatsApp cuando sea aprobada.`
        );


                reservationSucceeded =
                    true;

                track('reserva_creada', { metodo: payment });


            } catch (
                error
            ) {

                console.error(
                    '[RESERVAS] Error creando reserva:',
                    error
                );

                track('reserva_error', { metodo: payment });

                // Primero las horas al día; el motivo queda a la vista.
                await refreshSchedule().catch(() => {});



                message(
                    error.message ||

                    'No se pudo crear la reserva.',

                    'error'
                );


            }


            if (
                reservationSucceeded
            ) {


                message(
                    successMessage,
                    'success'
                );


                showNotice(
                    successMessage,
                    {
                        title:
                            'RESERVA ENVIADA',

                        success:
                            true,

                        autoCloseMs:
                            0,

                        extra:
                            bookedSlot
                                ? bookingLinks(bookedSlot)
                                : null
                    }
                );


                selected.clear();


                /*
                 * El comprobante ya se subió: lo quitamos
                 * para que una segunda reserva no reuse
                 * el mismo archivo sin querer.
                 */

                resetReceipt();


                /*
                 * Refrescar horas y simuladores
                 * después de reservar. Antes esto
                 * solo redibujaba las horas con el
                 * calendario viejo y marcaba todos
                 * los simuladores como libres, así
                 * que el que se acababa de reservar
                 * se podía volver a elegir y la
                 * segunda reserva fallaba con
                 * "Uno de esos simuladores acaba de
                 * ser reservado". availability()
                 * consulta los locks en vivo.
                 */
                try {

                    await refreshSchedule();

                } catch (
                    refreshError
                ) {

                    /*
                     * Si el refresco post-reserva falla,
                     * no queremos que parezca que la
                     * reserva falló: solo lo logueamos.
                     */

                    console.error(
                        '[RESERVAS] Error refrescando horarios post-reserva:',
                        refreshError
                    );
                }
            }


            if (
                submitButton
            ) {

                // La etiqueta depende del método de pago
                // (ver syncPaymentPanels() en paypal-checkout.js).
                submitButton.textContent =
                    submitButton.dataset.label ||
                    'CONTINUAR RESERVA';

                submitButton.removeAttribute(
                    'aria-busy'
                );
            }


            summary();
        }
    );


/* =========================================================
   INITIALIZE
   ========================================================= */

async function init() {

    console.log(
        '[RESERVAS] Inicializando...'
    );


    const requiredElements = {

        reservationForm:
            form,


        reservationDate:
            dateSelect,


        reservationTime:
            timeSelect,


        reservationDuration:
            durationSelect,


        standardGrid:
            grids.standard,


        premiumGrid:
            grids.premium
    };


    for (
        const [
            name,
            element
        ]
        of Object.entries(
            requiredElements
        )
    ) {

        if (
            !element
        ) {

            console.error(
                `[RESERVAS] Falta #${name} en reservas.html`
            );
        }
    }


    if (
        !dateSelect ||
        !timeSelect ||
        !durationSelect
    ) {

        console.error(
            '[RESERVAS] Faltan elementos esenciales del formulario.'
        );


        return;
    }


    updatePaymentAccess();

    try {

        await loadConfig();

        await loadCalendar();


        console.log(
            '[RESERVAS] Inicialización completada.'
        );


    } catch (
        error
    ) {

        console.error(
            '[RESERVAS] Error inicializando:',
            error
        );


        message(
            error.message,
            'error'
        );
    }


    summary();
}


init();

/* =========================================================
   COPY BANK ACCOUNT
   Botón "COPIAR" junto al número de cuenta (panel de
   transferencia): en el celular la gente salta a la app del
   banco, así que copiarlo con un toque ahorra errores.
   ========================================================= */

const bankCopyBtn =
    $('bankCopyBtn');

bankCopyBtn?.addEventListener(
    'click',
    async () => {

        const value =
            bankCopyBtn.dataset.copy || '';

        let copied = false;

        try {
            await navigator.clipboard.writeText(value);
            copied = true;
        } catch {
            // Fallback para navegadores sin Clipboard API (o sin HTTPS).
            const field = document.createElement('textarea');
            field.value = value;
            field.setAttribute('readonly', '');
            field.style.position = 'fixed';
            field.style.opacity = '0';
            document.body.appendChild(field);
            field.select();
            try {
                copied = document.execCommand('copy');
            } catch {
                copied = false;
            }
            field.remove();
        }

        bankCopyBtn.textContent =
            copied ? '¡COPIADO!' : 'NO SE PUDO';

        bankCopyBtn.classList.toggle('is-copied', copied);

        clearTimeout(bankCopyBtn._resetTimer);

        bankCopyBtn._resetTimer =
            setTimeout(
                () => {
                    bankCopyBtn.textContent = 'COPIAR';
                    bankCopyBtn.classList.remove('is-copied');
                },
                2000
            );
    }
);
