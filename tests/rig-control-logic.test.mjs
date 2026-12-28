import test from 'node:test';
import assert from 'node:assert/strict';
import {
    PRESETS, bestLaps, buildSession, countRigs, dealCar, formatLap, isOnline, monthName, openServers, presetOf, rigState, rigTrouble, troubles
} from '../js/rig-control-logic.js';

const server = { id: 's', ip: '192.168.1.12', http: 8081, clients: 2, cars: ['mx5', 'e30'] };
const driver = (id, name, car = 'mx5') => ({ id, rig: id.toUpperCase(), name, car, assists: PRESETS.pro.assists });

test('conexión y estado de cada simulador', () => {
    assert.equal(isOnline(1000, 70_000), true);
    assert.equal(isOnline(1000, 80_000), false);
    assert.equal(isOnline(undefined), false);
    assert.deepEqual(rigState({ online: true, driving: true }), ['live', 'EN PISTA']);
    assert.equal(rigState({ online: true })[1], 'ENCENDIDO');
    assert.equal(rigState({ online: false })[1], 'APAGADO');
    assert.equal(rigState({ online: false, error: 'el token no coincide' })[1], 'REVISAR');
    assert.deepEqual(countRigs([{ online: true, driving: true }, { online: true }, {}]), { total: 3, on: 2, driving: 1 });
});

test('dice qué le falta a cada simulador', () => {
    assert.equal(rigTrouble({ online: true, steam: false, missing: ['Assetto Corsa', 'iniciar sesión en Steam'] }), 'Falta: Assetto Corsa, iniciar sesión en Steam');
    assert.equal(rigTrouble({ online: true, steam: true, missing: [] }), '');
    assert.equal(rigTrouble({ online: true, steam: false }), 'Steam está cerrado'); // un agente viejo no manda `missing`
    assert.equal(rigTrouble({ online: false, wake: false, missing: ['x'] }), 'Encendelo a mano la primera vez');
    assert.equal(rigTrouble({ online: true, error: 'el token no coincide', missing: ['x'] }), 'el token no coincide');
});

test('las ayudas vuelven a su nivel, o quedan a su gusto', () => {
    for (const id of Object.keys(PRESETS)) assert.equal(presetOf(PRESETS[id].assists), id);
    assert.equal(presetOf({ ...PRESETS.pro.assists, IDEAL_LINE: 1 }), 'propio');
});

test('solo se ofrecen los servidores que están corriendo', () => {
    const lan = { addresses: ['192.168.1.12'], running: ['a'], servers: [
        { id: 'a', name: 'Noche', clients: 5, track: 'monza', http: 8081, entries: [{ model: 'mx5' }, { model: 'mx5' }, { model: 'e30' }] }, { id: 'b', name: 'Otro', entries: [] }] };
    assert.deepEqual(openServers(lan), [{ id: 'a', name: 'Noche', track: 'monza', clients: 5, ip: '192.168.1.12', http: 8081, cars: ['mx5', 'e30'] }]);
    assert.deepEqual(openServers({ ...lan, addresses: [] }), []);
    assert.deepEqual(openServers(undefined), []);
    assert.deepEqual([0, 1, 2].map((i) => dealCar(server, i)), ['mx5', 'e30', 'mx5']);
    assert.equal(dealCar({ cars: [] }, 1), '');
});

test('la sesión sale completa o dice qué falta', () => {
    assert.deepEqual(buildSession(server, [driver('a', '  Ana   López ')]).payload, {
        server: { ip: '192.168.1.12', http: 8081 }, drivers: [{ id: 'a', name: 'Ana López', car: 'mx5', assists: PRESETS.pro.assists }]
    });
    const error = (...drivers) => buildSession(server, drivers).error;
    assert.match(buildSession(undefined, []).error, /servidor/);
    assert.match(error(), /al menos un/);
    assert.match(error(driver('a', ' ')), /Falta el nombre del piloto en A/);
    assert.match(error(driver('a', 'x'.repeat(33))), /muy largo/);
    assert.match(error(driver('a', 'Ana'), driver('b', 'ANA')), /dos simuladores/);
    assert.match(error(driver('a', 'Ana', 'f40')), /auto de Ana/);
    assert.match(error(driver('a', 'A'), driver('b', 'B'), driver('c', 'C')), /2 plazas y marcaste 3/);
});

test('se listan los que fallaron y los que entraron con aviso', () => {
    const result = { details: { a: { ok: true, message: '' }, b: { ok: false, message: 'está apagado' }, c: { ok: true, message: 'el servidor no permite: ABS' } } };
    assert.deepEqual(troubles(result, [{ id: 'b', name: 'SIM-02' }]), [
        { name: 'SIM-02', ok: false, message: 'está apagado' }, { name: 'c', ok: true, message: 'el servidor no permite: ABS' }]);
    assert.deepEqual(troubles({}, []), []);
});

test('tiempos del reto, del más rápido al más lento', () => {
    const laps = [{ track: 'monza', car: 'e30', ms: 90000 }, { track: 'monza', car: 'e30', ms: 83456 }, { track: 'spa', car: 'e30', ms: 1 }];
    assert.deepEqual(bestLaps(laps, { track: 'monza', car: 'e30' }).map((l) => l.ms), [83456, 90000]);
    assert.deepEqual(bestLaps(laps, undefined), []);
    assert.equal(formatLap(83456), '1:23.456');
    assert.equal(formatLap(60007), '1:00.007');
    assert.match(monthName('2027-01'), /ENERO.*2027/);
});
