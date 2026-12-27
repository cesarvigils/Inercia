/*
 * SERVIDORES, sin DOM ni Firebase (tests/servers-logic.test.mjs).
 *
 * Los autos y las pistas viajan con el nombre de su carpeta (ks_mazda_mx5_cup)
 * porque así los pide Assetto. En pantalla va siempre el nombre original, que
 * el agente lee del juego y manda en library.names.
 */

export const MAX_RIGS = 10;
const ONLINE_MS = 45_000;

const byName = new Intl.Collator('es', { numeric: true, sensitivity: 'base' }).compare;

/* Sin nombre original (agente viejo o mod sin ficha): la carpeta, ordenada. */
export function humanize(folder) {
    return String(folder || '')
        .replace(/^ks_/, '')
        .split(/[_\s]+/)
        .filter(Boolean)
        .map((word) => (/\d/.test(word) || /^(gt|gp|bmw|amg|rs|ac)$/i.test(word) ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1)))
        .join(' ');
}

const lastTrack = (id) => String(id || '').split('../').at(-1);

export const carName = (library, id) => library?.names?.cars?.[id] || humanize(id);
export const trackName = (library, id) =>
    library?.names?.tracks?.[id] || lastTrack(id).split('/').map(humanize).filter(Boolean).join(' - ');

/* "0_rosso_corsa" -> "Rosso Corsa"; "01" queda igual. */
export const skinName = (id) => humanize(String(id).replace(/^\d+[_\s]+(?=\D)/, ''));
/* "bmw_m3_e30__lluvia.ini" -> "lluvia" */
export const setupName = (id) => String(id).split('__').slice(1).join('__').replace(/\.ini$/i, '') || String(id);

/*
 * [{ id, label }] por nombre. Si dos carpetas se llaman igual se agrega la
 * carpeta, que es lo único que las distingue.
 */
export function named(ids, nameOf) {
    const list = ids.map((id) => ({ id, label: nameOf(id) }));
    const times = new Map();
    for (const { label } of list) times.set(label, (times.get(label) || 0) + 1);
    return list
        .map((x) => (times.get(x.label) > 1 ? { ...x, label: `${x.label} (${x.id})` } : x))
        .sort((a, b) => byName(a.label, b.label));
}

export const carsOf = (library) => named(Object.keys(library?.cars || {}), (id) => carName(library, id));
export const tracksOf = (library) => named(library?.tracks || [], (id) => trackName(library, id));

/* El agente nuevo manda los nombres; el viejo no. */
export const hasNames = (library) => Boolean(library?.names);

/* La parrilla: los autos se repiten en orden hasta llenar las plazas. */
export function gridOf(entries, clients) {
    const count = new Map();
    for (let i = 0; i < clients && entries.length; i++) {
        const { model } = entries[i % entries.length];
        count.set(model, (count.get(model) || 0) + 1);
    }
    return [...count].map(([model, total]) => ({ model, total }));
}

export const portsOf = (server) => [...new Set([server.port, server.tcp || server.port, server.http])];

/* Los primeros puertos que no usa ningún otro perfil. */
export function freePorts(servers) {
    const used = new Set(servers.flatMap(portsOf));
    const free = (port) => {
        while (used.has(port)) port++;
        used.add(port);
        return port;
    };
    return { port: free(9600), http: free(8081) };
}

export const seatsInUse = (servers, running) => servers.filter((s) => running.includes(s.id)).reduce((sum, s) => sum + s.clients, 0);

/* Por qué no se puede iniciar ("" si se puede). */
export function startProblem(server, servers, running) {
    const seats = seatsInUse(servers, running);
    if (seats + server.clients > MAX_RIGS) return `Pide ${server.clients} plazas y quedan ${Math.max(0, MAX_RIGS - seats)} de ${MAX_RIGS}.`;
    const mine = portsOf(server);
    const clash = servers.find((s) => s.id !== server.id && running.includes(s.id) && portsOf(s).some((port) => mine.includes(port)));
    return clash ? `Usa el mismo puerto que ${clash.title || clash.name}.` : '';
}

/* { label, tone: '' | 'live' | 'wait' } de un servidor. */
export function serverState(running, info) {
    if (!running) return { label: 'DETENIDO', tone: '' };
    if (!info) return { label: 'EN MARCHA, SIN VERIFICAR', tone: 'wait' };
    if (!info.http) return { label: 'ARRANCANDO O SIN RESPUESTA', tone: 'wait' };
    return info.udp ? { label: 'EN MARCHA', tone: 'live' } : { label: 'NO SALE EN LA LISTA LAN', tone: 'wait' };
}

export const isOnline = (at, now = Date.now()) => Boolean(at) && now - at < ONLINE_MS;

const PRIVATE_IP = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+$/;
export const invitesOf = (addresses, http) =>
    (addresses || [])
        .filter((ip) => PRIVATE_IP.test(ip))
        .map((ip) => {
            const query = new URLSearchParams({ ip, httpPort: String(http) });
            return { address: `${ip}:${http}`, link: `https://acstuff.club/s/q:race/online/join?${query}`, open: `acmanager://race/online/join?${query}` };
        });

/* Primero los que están en marcha, después por nombre. */
export const sortServers = (servers, running) =>
    servers.slice().sort((a, b) => running.includes(b.id) - running.includes(a.id) || byName(a.title || a.name, b.title || b.name));

/* Lo que está mal en el formulario ("" si está bien). Lo mismo revisa agent/lan.py. */
export function formProblem(p, library) {
    if (!/^[\p{L}\p{N}_ .()-]{1,55}$/u.test(p.name) || !p.name.trim()) return 'El nombre solo lleva letras, números, espacios, puntos, guiones y paréntesis.';
    if (!library.tracks.includes(p.track)) return 'Esa pista ya no está instalada. Elegí otra.';
    if (p.entries.some((e) => !library.cars[e.model])) return 'Uno de los autos ya no está instalado. Elegí otro.';
    if (p.entries.length > p.clients) return `Hay ${p.entries.length} autos para ${p.clients} plazas. Quitá autos o subí las plazas.`;
    if (p.port === p.http) return 'El puerto del juego y el HTTP tienen que ser distintos.';
    return '';
}
