/*
 * js/suscripcion.js
 *
 * Membership page (suscripcion.html).
 *   1. Lists the plans from GET /api/subscription/plans (tier, period and
 *      price as PayPal has them) as one comparison panel: pick the billing
 *      period, then Gold / Platino / Zafiro side by side.
 *   2. SUSCRIBIRME: a signed-out visitor gets the login modal (js/auth.js);
 *      a signed-in one gets POST /api/subscription/create { planId } and is
 *      sent to PayPal's approval page.
 *   3. PayPal sends the buyer back to /suscripcion?membresia=aprobada&
 *      subscription_id=I-... (or =cancelada). The page then calls POST
 *      /api/subscription/activate, which re-reads the subscription from
 *      PayPal before recording anything.
 * The current membership (GET /api/subscription/status) is shown above
 * the plans for a signed-in member. Nothing here grants access by itself.
 *   4. MEJORAR SUSCRIPCIÓN: for a member below Zafiro, the higher tiers'
 *      buttons (and a shortcut in the member banner) call POST
 *      /api/subscription/upgrade { planId }, which revises the same PayPal
 *      subscription to the new plan; PayPal sends the buyer back with
 *      ?membresia=mejorada (or =mejora-cancelada) and the page re-syncs it
 *      through /api/subscription/activate.
 *
 * While memberships are paused (MEMBERSHIPS_OPEN in lib/features.js) the page
 * has no plans: only the notice, the member's status and returns from PayPal.
 */

import { auth } from '../firebase-config.js';
import { onAuthStateChanged } from 'firebase/auth';
import { MEMBERSHIPS_OPEN } from '../lib/features.js';
import { perkLines } from '../lib/membership-perks.js';

const TIERS = ['Gold', 'Platino', 'Zafiro'];
const PERIODS = [
    ['mensual', 'MENSUAL', '/ mes'],
    ['trimestral', 'TRIMESTRAL', 'cada 3 meses'],
    ['semestral', 'SEMESTRAL', 'cada 6 meses'],
    ['anual', 'ANUAL', 'al año']
];

const periodsEl = document.getElementById('subPeriods');
const tiersEl = document.getElementById('subTiers');
const noticeEl = document.getElementById('subNotice');

let plans = [];
let period = null;
let membership = null;
let busy = false;


/* ---------------------------------------------------------
   Helpers
   --------------------------------------------------------- */

function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
}

async function api(path, { method = 'GET', body, user } = {}) {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;

    const response = await fetch(path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined
    });
    const data = await response.json().catch(() => null);

    if (!response.ok || data === null) {
        const error = new Error(data?.error || 'No pudimos completar la operación.');
        error.status = response.status;
        throw error;
    }

    return data;
}

function notice(kind, title, text) {
    noticeEl.replaceChildren(el('strong', null, title));
    if (text) noticeEl.append(el('span', null, text));
    noticeEl.dataset.kind = kind;
    noticeEl.hidden = false;
}

function formatUsd(price) {
    const value = Number(price?.value);
    if (!Number.isFinite(value)) return '—';
    return `$${value.toFixed(2)}`;
}

/*
 * Prices are shown in lempiras. PayPal bills the plans in USD (it doesn't
 * support HNL), so the API converts them with the same HNL/USD rate as
 * reservations (`priceHNL`); the USD amount PayPal will charge goes in the
 * small print. Without a configured rate it falls back to USD.
 */
function planPrice(plan) {
    const hnl = Number(plan.priceHNL);
    if (Number.isFinite(hnl) && hnl > 0) {
        return {
            main: `L ${hnl.toLocaleString('es-HN')}`,
            note: plan.price?.value ? `Se cobra ${formatUsd(plan.price)} USD en PayPal` : null
        };
    }
    return { main: formatUsd(plan.price), note: null, currency: plan.price?.currency || 'USD' };
}

const PERIOD_MONTHS = { mensual: 1, trimestral: 3, semestral: 6, anual: 12 };

/*
 * Cuánto se ahorra pagando cada 3 / 6 / 12 meses contra pagar mes a mes el
 * mismo nivel. Compara en lempiras (o en USD si no hay tipo de cambio).
 * null si no hay plan mensual para comparar o si no se ahorra nada.
 */
function planSavings(plan) {
    const months = PERIOD_MONTHS[plan.period];
    if (!months || months === 1) return null;

    const monthly = plans.find((item) => item.tier === plan.tier && item.period === 'mensual');
    if (!monthly) return null;

    const amount = (item) => {
        const hnl = Number(item.priceHNL);
        if (Number.isFinite(hnl) && hnl > 0) return { value: hnl, hnl: true };
        const usd = Number(item.price?.value);
        return Number.isFinite(usd) && usd > 0 ? { value: usd, hnl: false } : null;
    };

    const own = amount(plan);
    const base = amount(monthly);
    if (!own || !base || own.hnl !== base.hnl) return null;

    const full = base.value * months;
    const saved = full - own.value;
    if (saved <= 0) return null;

    const format = (value) => (own.hnl
        ? `L ${Math.round(value).toLocaleString('es-HN')}`
        : `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

    return {
        text: `Ahorrás ${format(saved)} (${Math.round((saved / full) * 100)}%) contra pagar mes a mes`,
        perMonth: `Sale a ${format(own.value / months)} por mes`
    };
}

function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleDateString('es-HN', { day: 'numeric', month: 'short', year: 'numeric' }).replace('.', '').toUpperCase();
}

/* ---------------------------------------------------------
   Rendering
   --------------------------------------------------------- */

function renderPeriods() {
    periodsEl.replaceChildren();

    const available = PERIODS.filter(([key]) => plans.some((plan) => plan.period === key));

    available.forEach(([key, label], index) => {
        const tab = el('button', 'sub-period', label);
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        tab.dataset.period = key;
        tab.setAttribute('aria-selected', String(key === period));
        tab.tabIndex = key === period ? 0 : -1;
        tab.classList.toggle('active', key === period);

        tab.addEventListener('click', () => {
            period = key;
            renderPeriods();
            renderTiers();
        });

        tab.addEventListener('keydown', (event) => {
            if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
            const step = event.key === 'ArrowRight' ? 1 : -1;
            period = available[(index + step + available.length) % available.length][0];
            renderPeriods();
            renderTiers();
            periodsEl.querySelector(`[data-period="${period}"]`)?.focus();
        });

        periodsEl.append(tab);
    });
}

function tierLadder(level) {
    const ladder = el('span', 'sub-ladder');
    ladder.setAttribute('aria-hidden', 'true');
    for (let i = 1; i <= 3; i += 1) ladder.append(el('i', i <= level ? 'is-on' : null));
    return ladder;
}

function renderTiers() {
    tiersEl.replaceChildren();

    const suffix = PERIODS.find(([key]) => key === period)?.[2] || '';

    TIERS.forEach((tier, index) => {
        const plan = plans.find((item) => item.tier === tier && item.period === period);
        const column = el('article', 'sub-tier');
        column.dataset.tier = tier.toLowerCase();

        const head = el('div', 'sub-tier-head');
        head.append(el('h2', 'sub-tier-name', tier.toUpperCase()), tierLadder(index + 1));
        column.append(head);

        // Beneficios (los mismos en todas las frecuencias de pago).
        const perks = el('ul', 'sub-perks');
        perks.setAttribute('aria-label', `Beneficios ${tier}`);
        perkLines(tier).forEach((line) => perks.append(el('li', null, line)));

        if (!plan) {
            column.append(el('p', 'sub-tier-missing', 'No disponible con esta frecuencia.'), perks);
            tiersEl.append(column);
            return;
        }

        const shown = planPrice(plan);
        const price = el('p', 'sub-price');
        price.append(
            el('strong', null, shown.main),
            el('span', null, shown.currency ? `${shown.currency} ${suffix}` : suffix)
        );
        column.append(price);
        const savings = planSavings(plan);
        if (savings) {
            const box = el('p', 'sub-savings');
            box.append(el('strong', null, savings.text), el('span', null, savings.perMonth));
            column.append(box);
        }
        if (shown.note) column.append(el('p', 'sub-price-note', shown.note));
        column.append(perks);

        const current = membership?.active && membership.tier === tier && membership.period === period;
        const upgrade = isUpgrade(tier);
        const button = el(
            'button',
            upgrade ? 'sub-cta sub-cta--upgrade' : 'sub-cta',
            current ? 'TU PLAN ACTUAL' : upgrade ? 'MEJORAR SUSCRIPCIÓN' : 'SUSCRIBIRME'
        );
        button.type = 'button';

        if (upgrade) {
            column.classList.add('is-upgrade');
            button.disabled = !canUpgrade();
            if (button.disabled) button.title = upgradeBlockedReason();
            button.addEventListener('click', () => upgradeTo(plan));
        } else {
            button.disabled = Boolean(membership?.active);
            if (membership?.active && !current) button.title = 'Ya tenés una membresía activa.';
            button.addEventListener('click', () => subscribe(plan));
        }

        column.append(button);

        tiersEl.append(column);
    });
}

function renderMembership() {
    if (!membership?.active) return;

    const tier = membership.tier ? membership.tier.toUpperCase() : 'ACTIVA';
    const until = membership.status === 'ACTIVE' && !membership.manual
        ? membership.nextBillingTime && `Próximo cobro ${formatDate(membership.nextBillingTime)}`
        : membership.paidThrough && `Activa hasta ${formatDate(membership.paidThrough)}`;

    notice('member', `TU MEMBRESÍA: ${tier}`, until || null);

    // Below Zafiro: a MEJORAR SUSCRIPCIÓN shortcut to the higher tiers.
    if (MEMBERSHIPS_OPEN && TIERS.some((name) => isUpgrade(name))) {
        const shortcut = el('button', 'sub-notice-action', 'MEJORAR SUSCRIPCIÓN');
        shortcut.type = 'button';
        shortcut.addEventListener('click', showUpgrades);
        noticeEl.append(shortcut);
    }
}

/* ---------------------------------------------------------
   Upgrades (MEJORAR SUSCRIPCIÓN)
   --------------------------------------------------------- */

// A higher tier than the member's current one.
function isUpgrade(tier) {
    if (!membership?.active || !membership.tier) return false;
    return TIERS.indexOf(tier) > TIERS.indexOf(membership.tier);
}

// An ACTIVE membership can be upgraded: a PayPal one is revised in place, one
// granted by hand (no subscriptionId) starts a real PayPal subscription on the
// new plan instead. A cancelled one can't.
function canUpgrade() {
    return membership?.status === 'ACTIVE';
}

function upgradeBlockedReason() {
    return 'Tu membresía está cancelada; podés suscribirte de nuevo cuando termine.';
}

// Scrolls to the plans and makes the higher tiers pulse once.
function showUpgrades() {
    document.querySelector('.sub-plans')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

    tiersEl.querySelectorAll('.sub-tier.is-upgrade').forEach((column, index) => {
        column.classList.remove('is-highlight');
        void column.offsetWidth;
        column.style.animationDelay = `${0.25 + index * 0.12}s`;
        column.classList.add('is-highlight');
        column.addEventListener('animationend', () => column.classList.remove('is-highlight'), { once: true });
    });

    tiersEl.querySelector('.sub-cta--upgrade:not(:disabled)')?.focus({ preventScroll: true });
}

async function upgradeTo(plan) {
    if (busy) return;

    const user = auth.currentUser;
    if (!user) return;

    // No PayPal subscription to revise (granted by hand): subscribe for real.
    if (!membership?.subscriptionId) {
        subscribe(plan);
        return;
    }

    busy = true;
    tiersEl.querySelectorAll('.sub-cta').forEach((button) => { button.disabled = true; });
    notice('info', `MEJORANDO A ${plan.tier.toUpperCase()}…`, 'Te llevamos a PayPal para que apruebes el cambio.');

    try {
        const data = await api('/api/subscription/upgrade', { method: 'POST', body: { planId: plan.id }, user });
        window.location.assign(data.approveUrl);
    } catch (error) {
        console.error('[SUSCRIPCIÓN] No se pudo mejorar:', error);
        notice('error', 'NO PUDIMOS MEJORAR TU MEMBRESÍA', error.message);
        busy = false;
        renderTiers();
    }
}

/* ---------------------------------------------------------
   Actions
   --------------------------------------------------------- */

async function subscribe(plan) {
    if (busy) return;

    const user = auth.currentUser;

    if (!user) {
        // js/auth.js opens the login modal for a signed-out click.
        document.getElementById('authBtn')?.click();
        return;
    }

    busy = true;
    tiersEl.querySelectorAll('.sub-cta').forEach((button) => { button.disabled = true; });

    try {
        const data = await api('/api/subscription/create', { method: 'POST', body: { planId: plan.id }, user });

        if (!data.approveUrl) throw new Error('PayPal no devolvió el enlace de pago.');

        window.location.assign(data.approveUrl);
    } catch (error) {
        console.error('[SUSCRIPCIÓN] No se pudo iniciar:', error);
        notice('error', 'NO PUDIMOS INICIAR EL PAGO', error.message);
        busy = false;
        renderTiers();
    }
}

async function confirmReturn(user) {
    const params = new URLSearchParams(window.location.search);
    const result = params.get('membresia');
    if (!result) return false;

    // Drop PayPal's query string so a reload doesn't repeat this.
    window.history.replaceState(null, '', window.location.pathname);

    if (result === 'cancelada') {
        notice('info', 'PAGO CANCELADO', 'No se hizo ningún cobro.');
        return false;
    }

    if (result === 'mejora-cancelada') {
        notice('info', 'MEJORA CANCELADA', 'Tu membresía sigue igual.');
        return false;
    }

    if (result === 'mejorada') {
        notice('info', 'CONFIRMANDO LA MEJORA…');

        try {
            // PayPal may not add subscription_id after a revise; use the member's own.
            const status = await api('/api/subscription/status', { user });
            const id = params.get('subscription_id') || status.subscriptionId;
            if (!id) throw new Error('Sin suscripción.');

            await api('/api/subscription/activate', { method: 'POST', body: { subscriptionID: id }, user });
            notice('success', '¡LISTO! TU MEMBRESÍA SE ACTUALIZÓ', 'Puede tardar unos minutos en verse el nuevo nivel.');
            return true;
        } catch (error) {
            console.error('[SUSCRIPCIÓN] No se pudo confirmar la mejora:', error);
            notice('error', 'NO PUDIMOS CONFIRMAR LA MEJORA', 'Si la aprobaste en PayPal, se va a ver en unos minutos.');
            return false;
        }
    }

    const subscriptionID = params.get('subscription_id');
    if (result !== 'aprobada' || !subscriptionID) return false;

    notice('info', 'CONFIRMANDO TU MEMBRESÍA…');

    try {
        await api('/api/subscription/activate', { method: 'POST', body: { subscriptionID }, user });
        notice('success', '¡LISTO! TU MEMBRESÍA ESTÁ ACTIVA', 'La vas a ver también en tu perfil.');
        return true;
    } catch (error) {
        console.error('[SUSCRIPCIÓN] No se pudo confirmar:', error);
        notice(
            'error',
            'NO PUDIMOS CONFIRMAR TU MEMBRESÍA',
            'Si PayPal te cobró, se va a activar sola en unos minutos.'
        );
        return false;
    }
}

/* ---------------------------------------------------------
   Init
   --------------------------------------------------------- */

async function loadPlans() {
    try {
        plans = (await api('/api/subscription/plans')).plans || [];
    } catch (error) {
        console.error('[SUSCRIPCIÓN] No se pudieron leer los planes:', error);
        plans = [];
    }

    if (!plans.length) {
        tiersEl.replaceChildren(el('p', 'sub-state', 'LOS PLANES NO ESTÁN DISPONIBLES EN ESTE MOMENTO.'));
        return;
    }

    period = PERIODS.map(([key]) => key).find((key) => plans.some((plan) => plan.period === key));
    renderPeriods();
    renderTiers();
}

async function loadMembership(user, { keepNotice = false } = {}) {
    membership = null;

    if (user) {
        try {
            membership = await api('/api/subscription/status', { user });
        } catch (error) {
            console.warn('[SUSCRIPCIÓN] No se pudo leer la membresía:', error.message);
        }
    }

    if (!keepNotice) renderMembership();
    if (plans.length) renderTiers();
}

// Paused: no plans to show, but members still see their status here.
const plansReady = MEMBERSHIPS_OPEN ? loadPlans() : Promise.resolve();
let returnHandled = false;

onAuthStateChanged(auth, async (user) => {
    await plansReady;

    let confirmed = false;

    if (user && !returnHandled) {
        returnHandled = true;
        confirmed = await confirmReturn(user);
    }

    await loadMembership(user, { keepNotice: confirmed });
});
