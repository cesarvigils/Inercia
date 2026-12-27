const NAMES = {
    1: ['Blanco y negro', 'Sin color. El único naranja es el botón.'],
    2: ['Hoja', 'La reserva como una hoja impresa sobre el negro.'],
    3: ['Bloque naranja', 'El naranja es un bloque con letra negra encima.'],
    4: ['Color del estado', 'Amarillo si falta revisar, verde si está confirmada.'],
    5: ['Tonos suaves', 'Hueso y cobre, sin blanco ni naranja puros.']
};

const wall = document.getElementById('wall');
let state = 'pendiente';

for (const [version, [name, text]] of Object.entries(NAMES)) {
    const card = document.createElement('article');
    card.innerHTML = `<h2><span>${version}</span> ${name}</h2><p>${text}</p>
        <a class="phone" aria-label="Ver completa la versión ${version}, ${name}"><iframe tabindex="-1" title="Versión ${version}" loading="lazy"></iframe></a>`;
    card.dataset.version = version;
    wall.append(card);
}

function draw() {
    for (const card of wall.children) {
        const url = `/confirmacion.html?v=${card.dataset.version}&estado=${state}`;
        card.querySelector('a').href = url;
        card.querySelector('iframe').src = `${url}&marco=1`;
    }
    document.querySelectorAll('[data-state]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.state === state)));
}

document.querySelector('.switch').addEventListener('click', (event) => {
    if (!event.target.dataset.state) return;
    state = event.target.dataset.state;
    draw();
});
draw();
