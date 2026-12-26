/*
 * js/analytics.js
 *
 * Visitor statistics (Vercel Web Analytics, already on in the project): page
 * views and the steps of a booking, so it's possible to see where people
 * leave. No cookies and no personal data: never pass a name, phone, email or
 * reservation code to track().
 *
 * Only on the published site: not in `vite dev` nor in the demo.
 */

const on = import.meta.env.PROD && !__DEMO__;

if (on) {
    window.va = window.va || ((...args) => {
        (window.vaq = window.vaq || []).push(args);
    });
    const script = document.createElement('script');
    script.defer = true;
    script.src = '/_vercel/insights/script.js';
    document.head.append(script);
}

const sent = new Set();

/* Once per page load for each name, so a funnel counts people, not clicks. */
export function track(name, data = {}) {
    if (sent.has(name)) return;
    sent.add(name);
    if (on) window.va('event', { name, data });
}
