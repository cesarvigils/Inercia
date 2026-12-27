const IDEAS = {
    1: ['Pizarra de pits', 'La que el equipo le muestra al piloto desde el muro.'],
    2: ['Pase de paddock', 'De cartón y con cinta, como los de los años 70.'],
    3: ['Parrilla de salida', 'Tus simuladores en su lugar de la parrilla.'],
    4: ['Foto', 'El simulador que reservaste, en grande.'],
    5: ['Las luces del local', 'Un cartel con las líneas y colores de tu pared.']
};

const wall = document.getElementById('wall');
let state = 'pendiente';

for (const [version, [name, text]] of Object.entries(IDEAS)) {
    const row = document.createElement('article');
    row.dataset.version = version;
    row.innerHTML = `<div class="name"><h2>${version}. ${name}</h2><p>${text}</p><a class="open">Ver completa</a></div>
        <div class="frames">
          <a class="frame wide" tabindex="-1" aria-hidden="true"><iframe tabindex="-1" title="${name}, computadora" loading="lazy"></iframe></a>
          <a class="frame tall" tabindex="-1" aria-hidden="true"><iframe tabindex="-1" title="${name}, teléfono" loading="lazy"></iframe></a>
        </div>`;
    row.querySelector('.open').setAttribute('aria-label', `Ver completa: ${name}`);
    wall.append(row);
}

function draw() {
    for (const row of wall.children) {
        const url = `/confirmacion.html?v=${row.dataset.version}&estado=${state}`;
        row.querySelectorAll('a').forEach((link) => { link.href = url; });
        row.querySelectorAll('iframe').forEach((frame) => { frame.src = `${url}&marco=1`; });
    }
    document.querySelectorAll('[data-state]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.state === state)));
}

document.querySelector('.switch').addEventListener('click', (event) => {
    if (!event.target.dataset.state) return;
    state = event.target.dataset.state;
    draw();
});
draw();
