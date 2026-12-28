/*
 * CONTROL DE LOS PCS (en RIGS), sin DOM ni Firebase (tests/rig-control-logic.test.mjs).
 *
 * El programa de la PC de control (repo Inercia-Rigs) publica acRigs/status y
 * cumple lo que se deja en acRigs/request:
 *   status  { at, build, rigs: [{ id, name, online, driving, steam, wake, error, missing, driver }], results: [{ id, failed, message, details }] }
 */

const ONLINE_MS = 75_000;
export const MAX_NAME = 32;

export const isOnline = (at, now = Date.now()) => Boolean(at) && now - at < ONLINE_MS;

/* Las que decide el piloto. Daños, gasolina y llantas las pone el servidor. */
export const ASSISTS = [
    ['ABS', 'ABS', [[0, 'NO'], [1, 'DE FÁBRICA'], [2, 'SÍ']]],
    ['TRACTION_CONTROL', 'TRACCIÓN', [[0, 'NO'], [1, 'DE FÁBRICA'], [2, 'SÍ']]],
    ['STABILITY_CONTROL', 'ESTABILIDAD', [[0, 'NO'], [50, 'MEDIA'], [100, 'TOTAL']]],
    ['AUTO_SHIFTER', 'CAJA AUTOMÁTICA', [[0, 'NO'], [1, 'SÍ']]],
    ['AUTO_CLUTCH', 'EMBRAGUE AUTOMÁTICO', [[0, 'NO'], [1, 'SÍ']]],
    ['AUTO_BLIP', 'PUNTA-TACÓN AUTOMÁTICO', [[0, 'NO'], [1, 'SÍ']]],
    ['IDEAL_LINE', 'LÍNEA IDEAL', [[0, 'NO'], [1, 'SÍ']]]
];

const level = (...values) => Object.fromEntries(ASSISTS.map(([key], i) => [key, values[i]]));
export const PRESETS = {
    principiante: { label: 'PRINCIPIANTE', assists: level(2, 2, 50, 1, 1, 1, 1) },
    intermedio: { label: 'INTERMEDIO', assists: level(1, 1, 0, 0, 1, 1, 0) },
    pro: { label: 'PRO', assists: level(1, 1, 0, 0, 0, 0, 0) }
};

/* Qué nivel es, o 'propio' si se cambió algo a mano. */
export const presetOf = (assists) =>
    Object.keys(PRESETS).find((id) => ASSISTS.every(([key]) => PRESETS[id].assists[key] === assists[key])) || 'propio';

export function rigState(rig) {
    if (rig.error) return ['wait', 'REVISAR'];
    if (!rig.online) return ['', 'APAGADO'];
    return rig.driving ? ['live', 'EN PISTA'] : ['on', 'ENCENDIDO'];
}

export const countRigs = (rigs) => ({ total: rigs.length, on: rigs.filter((r) => r.online).length, driving: rigs.filter((r) => r.driving).length });

/* Los servidores a los que se puede mandar gente: corriendo y con dirección. */
export function openServers(lan) {
    const ip = lan?.addresses?.[0];
    if (!ip) return [];
    return (lan.servers || [])
        .filter((s) => lan.running?.includes(s.id))
        .map((s) => ({ id: s.id, name: s.title || s.name, track: s.track, clients: s.clients, ip, http: s.http, cars: [...new Set(s.entries.map((e) => e.model))] }));
}

/* Los autos repartidos en orden, para no elegir uno por uno. */
export const dealCar = (server, index) => server?.cars[index % (server.cars.length || 1)] || '';

const clean = (name) => String(name || '').trim().replace(/\s+/g, ' ');

/* Lo que hay que arreglar en un simulador. `missing` lo revisa el propio PC (agent/ready.py en Inercia-Rigs). */
export function rigTrouble(rig) {
    if (rig.error) return rig.error;
    if (!rig.online) return rig.wake ? '' : 'Encendelo a mano la primera vez';
    if (rig.missing?.length) return `Falta: ${rig.missing.join(', ')}`;
    return rig.steam ? '' : 'Steam está cerrado';
}

/* La ventana de INICIAR SESIÓN -> { payload } o { error }. */
export function buildSession(server, drivers) {
    if (!server) return { error: 'Elegí un servidor.' };
    if (!drivers.length) return { error: 'Marcá al menos un simulador.' };
    if (server.clients && drivers.length > server.clients) return { error: `Ese servidor es de ${server.clients} plazas y marcaste ${drivers.length}.` };
    const names = new Set();
    const list = [];
    for (const d of drivers) {
        const name = clean(d.name);
        if (!name) return { error: `Falta el nombre del piloto en ${d.rig}.` };
        if (name.length > MAX_NAME) return { error: `El nombre en ${d.rig} es muy largo: máximo ${MAX_NAME} letras.` };
        const key = name.toLowerCase();
        if (names.has(key)) return { error: `${name} está en dos simuladores: sus tiempos se mezclarían.` };
        names.add(key);
        if (!server.cars.includes(d.car)) return { error: `Elegí el auto de ${name}.` };
        list.push({ id: d.id, name, car: d.car, assists: d.assists });
    }
    return { payload: { server: { ip: server.ip, http: server.http }, drivers: list } };
}

/* Lo que salió mal (o a medias) en cada simulador. */
export const troubles = (result, rigs) =>
    Object.entries(result.details || {})
        .filter(([, d]) => !d.ok || d.message)
        .map(([id, d]) => ({ name: rigs.find((r) => r.id === id)?.name || id, ok: d.ok, message: d.message || 'no se pudo' }));

/* ---------------- tiempos para RESULTADOS ---------------- */

export function formatLap(ms) {
    const minutes = Math.floor(ms / 60000);
    const seconds = Math.floor((ms % 60000) / 1000);
    return `${minutes}:${String(seconds).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

export const bestLaps = (laps, challenge) =>
    challenge ? laps.filter((l) => l.track === challenge.track && l.car === challenge.car).sort((a, b) => a.ms - b.ms) : [];

export const monthName = (month) =>
    new Date(`${month}-15T12:00:00Z`).toLocaleDateString('es-HN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).toUpperCase();
