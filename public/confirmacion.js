const params = new URLSearchParams(window.location.search);
const version = Math.min(5, Math.max(1, Number(params.get('v')) || 1));
const done = params.get('estado') === 'confirmada';

document.body.classList.add(`v${version}`, done ? 'done' : 'waiting');
document.getElementById('title').textContent = done ? 'Tu reserva está confirmada' : 'Recibimos tu reserva';
document.getElementById('lead').textContent = done
    ? 'Te esperamos.'
    : 'Todavía no está confirmada: falta que revisemos tu comprobante. Te escribimos por WhatsApp al +504 9999-0000 cuando esté aprobada.';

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
    const estado = done ? 'confirmada' : 'pendiente';
    pick.append(link('Las 5', '/confirmaciones.html'),
        ...[1, 2, 3, 4, 5].map((n) => link(String(n), `?v=${n}&estado=${estado}`, n === version)),
        link(done ? 'Ver pendiente' : 'Ver confirmada', `?v=${version}&estado=${done ? 'pendiente' : 'confirmada'}`));
}
document.querySelector('main').addEventListener('click', (event) => {
    if (event.target.closest('a')) event.preventDefault();
});
