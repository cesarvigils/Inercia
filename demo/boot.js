/* Demo: el aviso con las cuentas, el bot de mentira y el reembolso de mentira. */
import './demo.css';
import { REFUND_ENDPOINT } from '../js/refund-logic.js';
import { ACCOUNTS, Timestamp, newId, reset, state } from './store.js';
import { doc, updateDoc } from './firebase/firestore.js';

const realFetch = window.fetch.bind(window);
window.fetch = async (url, options) => {
    if (!String(url).includes(REFUND_ENDPOINT)) return realFetch(url, options);
    const { reservationId, amountHNL } = JSON.parse(options.body);
    const { payment, pricing } = state.data.reservations[reservationId];
    const amount = Number(amountHNL) || pricing.total - (payment.refundedHNL || 0);
    const refundedHNL = (payment.refundedHNL || 0) + amount;
    const refunds = [...(payment.refunds || []), { id: newId(), amountHNL: amount, amountUSD: Math.round((amount / 26) * 100) / 100, at: new Date().toISOString(), byEmail: 'admin@inercia.test' }];
    await updateDoc(doc(null, 'reservations', reservationId), {
        payment: { ...payment, refundedHNL, refunds, refundedUSD: (refundedHNL / 26).toFixed(2), status: refundedHNL >= pricing.total ? 'refunded' : 'partially_refunded' }
    });
    return new Response(JSON.stringify({ ok: true, refundedHNL, amountHNL: amount }), { headers: { 'Content-Type': 'application/json' } });
};

state.data.settings.botStatus.lastSeen = Timestamp.now();

const bar = document.createElement('details');
bar.className = 'demo-bar';
bar.innerHTML = `<summary><b>DEMO</b> Datos inventados</summary>
    <p>Nada de esto es real ni toca el local.</p>
    <p>${ACCOUNTS.map((a, i) => `${i ? 'Empleado' : 'Admin'}: <code>${a.email}</code>`).join('<br>')}<br>Clave: <code>${ACCOUNTS[0].password}</code></p>
    <button type="button">EMPEZAR DE CERO</button>`;
bar.querySelector('button').onclick = () => { reset(); window.location.reload(); };
document.body.append(bar);

// En el demo el formulario ya viene lleno.
document.querySelector('#loginEmail').value = ACCOUNTS[0].email;
document.querySelector('#loginPassword').value = ACCOUNTS[0].password;
