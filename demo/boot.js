/*
 * demo/boot.js — turns the site into the demo. Loaded first on every page by
 * vite.config.js, only in a demo build: /api/* is answered in the browser
 * (demo/api.js), the card button charges nothing, and a bar at the bottom
 * says it's a demo and helps to test. See documentation/demo.md.
 */

import './demo.css';
import { approveAll, handle } from './api.js';
import { DEMO_EMAIL, DEMO_PASSWORD, reset } from './store.js';

/* ---------- /api ---------- */

const realFetch = window.fetch.bind(window);

window.fetch = async (input, options = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input, window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, options);

    // Long enough to see the loading states.
    await new Promise((resolve) => setTimeout(resolve, 220));
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    try {
        const method = String(options.method || 'GET').toUpperCase();
        return reply(200, handle(method, url, options.body ? JSON.parse(options.body) : null));
    } catch (error) {
        if (!error.status) console.error('[DEMO]', error);
        return reply(error.status || 500, { error: error.status ? error.message : 'Error de la demo.' });
    }
};

/* ---------- card ---------- */

window.paypal = {
    Buttons: ({ onClick, createOrder, onApprove, onCancel, onError }) => ({
        isEligible: () => true,
        render: async (target) => {
            const node = typeof target === 'string' ? document.querySelector(target) : target;
            const box = document.createElement('div');
            box.className = 'demo-card';
            box.innerHTML = `
                <button type="button" data-pay>PAGAR CON TARJETA (DEMO)</button>
                <div data-confirm hidden>
                    <p>Acá se abre PayPal. En la demo no se cobra nada.</p>
                    <button type="button" data-approve>SIMULAR PAGO</button>
                    <button type="button" data-cancel>CANCELAR</button>
                </div>`;
            node.replaceChildren(box);

            const pay = box.querySelector('[data-pay]');
            const confirm = box.querySelector('[data-confirm]');
            const show = (open) => { pay.hidden = open; confirm.hidden = !open; };
            let orderID = null;

            pay.addEventListener('click', async () => {
                let allowed = true;
                await onClick?.({}, { resolve: () => {}, reject: () => { allowed = false; } });
                if (!allowed) return;
                pay.disabled = true;
                try {
                    orderID = await createOrder();
                    show(true);
                } catch (error) {
                    onError?.(error);
                } finally {
                    pay.disabled = false;
                }
            });
            box.querySelector('[data-approve]').addEventListener('click', async () => {
                show(false);
                await onApprove?.({ orderID });
            });
            box.querySelector('[data-cancel]').addEventListener('click', async () => {
                show(false);
                await onCancel?.({ orderID });
            });
        }
    })
};

/* ---------- demo bar ---------- */

const bar = document.createElement('aside');
bar.className = 'demo-bar';
bar.setAttribute('aria-label', 'Demo');
bar.innerHTML = `
    <details>
        <summary><b>DEMO</b> <span>Datos de prueba: nada es real</span></summary>
        <div class="demo-bar-body">
            <p>Cuenta de prueba: <code>${DEMO_EMAIL}</code> / <code>${DEMO_PASSWORD}</code></p>
            <p>Códigos: <code>GRATIS</code> (total L 0) y <code>DEMO20</code> (20%).</p>
            <p class="demo-bar-actions">
                <button type="button" data-approve-all>APROBAR LO PENDIENTE</button>
                <button type="button" data-reset>EMPEZAR DE CERO</button>
            </p>
            <p data-said role="status"></p>
        </div>
    </details>`;
bar.querySelector('[data-approve-all]').addEventListener('click', () => {
    const count = approveAll();
    bar.querySelector('[data-said]').textContent = count
        ? `Aprobadas: ${count}. Volvé a abrir tu perfil para verlo.`
        : 'No hay nada pendiente.';
    // The page of a booking asks the server again.
    if (count) document.dispatchEvent(new Event('visibilitychange'));
});
bar.querySelector('[data-reset]').addEventListener('click', () => {
    reset();
    window.location.reload();
});
document.body.append(bar);
