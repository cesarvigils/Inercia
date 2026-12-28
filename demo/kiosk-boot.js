/* Demo del kiosco: tarjetas de mentira para tocar sin lector, y un corte de internet. */
import './demo.css';
import { state } from './store.js';
import { network } from './kiosk-server.js';
import { onCard, sync } from '../js/kiosk.js';

const esc = (t) => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt()};`);
const label = (card, { accessPeople } = state.data) => esc(`${accessPeople[card.uid].name}${card.status === 'blocked' ? ' (bloqueada)' : accessPeople[card.uid].kind === 'staff' ? ' (equipo)' : ''}`);

const bar = document.createElement('details');
bar.className = 'demo-bar demo-kiosk';
bar.innerHTML = `<summary><b>DEMO</b> Pasar una tarjeta</summary>
    <div></div>
    <p>PIN de Rebeca: <code>4826</code>. Tomás crea el suyo la primera vez.</p>
    <label><input type="checkbox"> Sin internet</label>
    <p>Los datos son inventados. Abrí el panel en otra pestaña de este navegador para verlo en vivo. Un lector de verdad también funciona acá.</p>`;
// Se arma al abrirla: el panel pudo cambiar las tarjetas.
bar.ontoggle = () => {
    bar.querySelector('div').innerHTML = Object.entries(state.data.accessCards).map(([code, card]) => `<button type="button" data-code="${code}">${label(card)}</button>`).join('') + '<button type="button" data-code="0099999999">Tarjeta sin dueño</button>';
};
bar.onclick = (event) => {
    const code = event.target.closest('[data-code]')?.dataset.code;
    if (code) { bar.open = false; onCard(code); }
};
bar.querySelector('input').onchange = (event) => { network.online = !event.target.checked; sync(); };
document.body.append(bar);
