/* Demo: el aviso con las cuentas, el bot de mentira y el reembolso de mentira. */
import './demo.css';
import { REFUND_ENDPOINT } from '../js/refund-logic.js';
import { todayIn } from '../js/format.js';
import { ACCOUNTS, Timestamp, newId, reset, save, state } from './store.js';
import { doc, updateDoc } from './firebase/firestore.js';

const realFetch = window.fetch.bind(window);
window.fetch = async (url, options) => {
    if (!String(url).includes(REFUND_ENDPOINT)) return realFetch(url, options);
    const { reservationId, amountHNL } = JSON.parse(options.body);
    const { payment, pricing } = state.data.reservations[reservationId];
    const amount = Number(amountHNL) || pricing.total - (payment.refundedHNL || 0);
    const refundedHNL = (payment.refundedHNL || 0) + amount;
    const refunds = [...(payment.refunds || []), { id: newId(), amountHNL: amount, amountUSD: Math.round((amount / 26) * 100) / 100, at: new Date().toISOString(), byEmail: 'admin@inercia.test' }];
    await updateDoc(doc({}, 'reservations', reservationId), {
        payment: { ...payment, refundedHNL, refunds, refundedUSD: (refundedHNL / 26).toFixed(2), status: refundedHNL >= pricing.total ? 'refunded' : 'partially_refunded' }
    });
    return new Response(JSON.stringify({ ok: true, refundedHNL, amountHNL: amount }), { headers: { 'Content-Type': 'application/json' } });
};

state.data.settings.botStatus.lastSeen = Timestamp.now();
const beat = () => { state.data.acRigs.status.at = Timestamp.now(); };
beat();
setInterval(beat, 20_000);

// Siempre hay alguien en pista: tres reservas de hoy pasan a la hora actual.
{
    const { reservations, rigs } = state.data;
    const hour = Number(new Date().toLocaleString('en-US', { timeZone: 'America/Tegucigalpa', hour: 'numeric', hourCycle: 'h23' }));
    const day = todayIn();
    const now = Object.entries(reservations).filter(([id, r]) => !id.startsWith('en-pista') && r.date === day && r.status !== 'cancelled'
        && Number(r.time.slice(0, 2)) < hour + 1 && Number(r.time.slice(0, 2)) + r.duration > hour);
    const taken = new Set(now.flatMap(([, r]) => r.rigs.map((rig) => rig.id)));
    const free = ['std-2', 'pre-2', 'std-5', 'std-3', 'pre-3', 'std-4', 'std-1', 'pre-1', 'std-7'].filter((id) => !taken.has(id));
    const sessions = (state.data.sessions ??= {});
    const minute = 60000;
    // Al abrir el demo otro rato, los tres vuelven a estar jugando.
    ['en-pista-1', 'en-pista-2', 'en-pista-3'].forEach((id, i) => {
        const rig = rigs[free[i]];
        const session = sessions[`uso-${i}`];
        const elapsed = session ? Date.now() - session.startedAt.toMillis() : 0;
        if (!rig || !reservations[id] || (session && (session.endedAt || elapsed < 90 * minute))) return;
        const used = { id: free[i], name: rig.name, type: rig.type };
        Object.assign(reservations[id], { date: day, time: `${String(hour).padStart(2, '0')}:00`, rigs: [{ ...used, number: rig.number }] });
        sessions[`uso-${i}`] = {
            rigs: [used], date: day, startedAt: Timestamp.fromMillis(Date.now() - [18, 41, 63][i] * minute), endedAt: null, minutes: 60,
            customerName: reservations[id].customer.name, reservationId: id, reservationCode: reservations[id].code, walkIn: false, startedBy: 'demo-admin', startedByEmail: 'admin@inercia.test'
        };
        (state.data.rigUse ??= {})[free[i]] = { sessionId: `uso-${i}` };
    });
}

// El kiosco (otra pestaña) parte de estos mismos datos.
save();

const bar = document.createElement('details');
bar.className = 'demo-bar';
bar.innerHTML = `<summary><b>DEMO</b> Datos inventados</summary>
    <p>Nada de esto es real ni toca el local.</p>
    <p>${ACCOUNTS.map((a, i) => `${i ? 'Empleado' : 'Admin'}: <code>${a.email}</code>`).join('<br>')}<br>Clave: <code>${ACCOUNTS[0].password}</code></p>
    <p><a href="/kiosk.html" target="_blank">Abrir el kiosco de accesos</a></p>
    <button type="button">EMPEZAR DE CERO</button>`;
bar.querySelector('button').onclick = () => { reset(); window.location.reload(); };
document.body.append(bar);

// En el demo el formulario ya viene lleno.
document.querySelector('#loginEmail').value = ACCOUNTS[0].email;
document.querySelector('#loginPassword').value = ACCOUNTS[0].password;
