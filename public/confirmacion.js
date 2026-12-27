const params = new URLSearchParams(window.location.search);
const version = Math.min(5, Math.max(1, Number(params.get('v')) || 1));
const done = params.get('estado') === 'confirmada';

const logo = '<img class="logo" src="/media/logo.webp" width="800" height="209" alt="Simuladores Inercia">';
const title = done ? 'Tu reserva está confirmada' : 'Recibimos tu reserva';
const lead = done
    ? 'Ya está todo listo. Te esperamos.'
    : 'Falta que revisemos tu comprobante. Te escribimos por WhatsApp al +504 9999-0000 cuando esté aprobada.';
const state = `<div class="state"><h1>${title}</h1><p>${lead}</p></div>`;
const facts = (...only) => `<dl class="facts">${[
    ['hora', 'Horario', '2:00 a 4:00 p. m.'],
    ['simus', 'Simuladores', 'Simulador 1 y Premium 2'],
    ['pago', 'Pago', 'L 1,200 por transferencia'],
    ['codigo', 'Código', 'IN-261231-A4F <button type="button">Copiar</button>']
].filter(([key]) => only.includes(key)).map(([, name, value]) => `<div><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
const actions = `<div class="actions"><a href="#">Agregar a Google Calendar</a><a href="#">Agregar a iPhone u Outlook</a><a href="#">Cómo llegar</a></div>
    <p class="foot"><a href="#">Cambiar o cancelar</a><a href="#">Hacer otra reserva</a></p>`;

const tiles = (text) => [...text].map((letter) => `<i${letter === ' ' ? ' class="empty"' : letter === ':' ? ' class="colon"' : ''}>${letter}</i>`).join('');

const slots = ['1', '2', '3', '4', '5', '6', '7', '8', 'P1', 'P2'];
const mine = { 1: ['Simulador 1', 'g29'], P2: ['Premium 2', 'fanatec'] };

const ideas = {
    1: () => `${logo}<div class="cols">
        <div class="board" role="img" aria-label="Jueves 31 de diciembre. Entrás a las 2:00 p. m. y salís a las 4:00 p. m.">
          <p class="plate">Jueves</p>
          <p class="line">${tiles('31 DIC')}</p>
          <p class="line"><b><span>Entrás<small>p. m.</small></span></b>${tiles('2:00')}</p>
          <p class="line"><b><span>Salís<small>p. m.</small></span></b>${tiles('4:00')}</p>
          <p class="line duo"><b class="rig">Simulador 1</b><b class="rig">Premium 2</b></p>
        </div>
        <div class="side">${state}${facts('pago', 'codigo')}${actions}</div></div>`,

    2: () => `<div class="cols">
        <div class="hang"><span class="strap"></span><span class="clip"></span>
          <div class="pass">
            <span class="hole"></span>
            <p class="maker">Simuladores Inercia</p>
            <p class="gem"><span>31</span></p>
            <p class="date">Jueves 31 de diciembre</p>
            <p class="hour">2:00 a 4:00<small> p. m.</small></p>
            <p class="who">Simulador 1<br>Premium 2</p>
            <p class="band">${done ? 'Confirmada' : 'Falta aprobar'}</p>
          </div>
        </div>
        <div class="side">${state}${facts('pago', 'codigo')}${actions}</div></div>`,

    3: () => `${logo}${state}
        <p class="say"><span>Jueves 31</span> <span>de diciembre,</span> <span>de 2:00 a 4:00 p. m.</span></p>
        <div class="track"><ol class="grid">${slots.map((slot) => mine[slot]
        ? `<li class="mine"><img src="/media/wheel-${mine[slot][1]}.svg" alt=""><strong>${mine[slot][0]}</strong></li>`
        : `<li aria-hidden="true"><span>${slot}</span></li>`).join('')}</ol></div>
        <div class="under">${facts('pago', 'codigo')}<div>${actions}</div></div>`,

    4: () => `<figure class="photo"><img src="/media/rig-premium.webp" alt="Simulador premium de Inercia con tres pantallas"></figure>
        <div class="side">${logo}
          <p class="say"><span>Jueves 31</span> <span>de diciembre</span> <span>a las 2:00 p. m.</span></p>
          ${state}${facts('hora', 'simus', 'pago', 'codigo')}${actions}</div>`,

    5: () => `<div class="poster">
          <svg viewBox="0 0 700 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
            <g fill="none" stroke-width="54" stroke-linejoin="miter">
              <path stroke="#5b1fb0" d="M95 -40 V250 L25 420 V940"/>
              <path stroke="#8e2bd0" d="M205 -40 V210 L135 380 V940"/>
              <path stroke="#c4206e" d="M315 -40 V170 L245 340 V940"/>
              <path stroke="#e2322f" d="M385 -40 V130 L455 300 V940"/>
              <path stroke="#f4581c" d="M495 -40 V170 L565 340 V940"/>
              <path stroke="#ff8b00" d="M605 -40 V210 L675 380 V940"/>
            </g>
          </svg>
          <p class="n" aria-hidden="true">31</p>
        </div>
        <div class="side">${logo}<p class="say"><span>Jueves 31</span> <span>de diciembre</span><br><span>2:00 a 4:00 p. m.</span></p>${state}${facts('simus', 'pago', 'codigo')}${actions}</div>`
};

document.body.classList.add(`v${version}`, done ? 'done' : 'waiting');
document.getElementById('main').innerHTML = ideas[version]();

const pick = document.getElementById('pick');
if (params.has('marco')) pick.remove();
else {
    const link = (text, href, on) => {
        const node = document.createElement('a');
        node.textContent = text;
        node.href = href;
        if (on) node.setAttribute('aria-current', 'page');
        return node;
    };
    pick.append(link('Las 5', '/confirmaciones.html'),
        ...[1, 2, 3, 4, 5].map((n) => link(String(n), `?v=${n}&estado=${done ? 'confirmada' : 'pendiente'}`, n === version)),
        link(done ? 'Ver pendiente' : 'Ver confirmada', `?v=${version}&estado=${done ? 'pendiente' : 'confirmada'}`));
}
document.getElementById('main').addEventListener('click', (event) => {
    if (event.target.closest('a')) event.preventDefault();
});
