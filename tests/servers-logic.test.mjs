import test from 'node:test';
import assert from 'node:assert/strict';
import {
    carName, carsOf, formProblem, freePorts, gridOf, humanize, invitesOf, isOnline, named, serverState, setupName, skinName, sortServers, startProblem, trackName, tracksOf
} from '../js/servers-logic.js';

const library = {
    cars: { ks_mazda_mx5_cup: {}, bmw_m3_e30: {}, mod_a: {}, mod_b: {} },
    tracks: ['monza', 'ks_nurburgring/layout_gp_a'],
    names: { cars: { bmw_m3_e30: 'BMW M3 E30', mod_a: 'Audi R8', mod_b: 'Audi R8' }, tracks: { 'ks_nurburgring/layout_gp_a': 'Nürburgring - GP' } }
};
const server = (id, extra) => ({ id, name: id, clients: 5, port: 9600, http: 8081, ...extra });

test('nombre original, y la carpeta ordenada si no hay', () => {
    assert.equal(carName(library, 'bmw_m3_e30'), 'BMW M3 E30');
    assert.equal(carName(library, 'ks_mazda_mx5_cup'), 'Mazda MX5 Cup');
    assert.equal(carName(undefined, 'lotus_98t'), 'Lotus 98T');
    assert.equal(trackName(library, 'ks_nurburgring/layout_gp_a'), 'Nürburgring - GP');
    assert.equal(trackName({}, 'csp/2144/../ks_brands_hatch/indy'), 'Brands Hatch - Indy');
    assert.equal(humanize(''), '');
    assert.equal(skinName('0_rosso_corsa'), 'Rosso Corsa');
    assert.equal(skinName('01'), '01');
    assert.equal(setupName('bmw_m3_e30__lluvia.ini'), 'lluvia');
});

test('las listas van por nombre y distinguen los repetidos', () => {
    assert.deepEqual(carsOf(library).map((x) => x.label), ['Audi R8 (mod_a)', 'Audi R8 (mod_b)', 'BMW M3 E30', 'Mazda MX5 Cup']);
    assert.deepEqual(tracksOf(library).map((x) => x.id), ['monza', 'ks_nurburgring/layout_gp_a']);
    assert.deepEqual(named([], String), []);
});

test('parrilla: se repite en orden hasta llenar', () => {
    assert.deepEqual(gridOf([{ model: 'a' }, { model: 'b' }], 5), [{ model: 'a', total: 3 }, { model: 'b', total: 2 }]);
    assert.deepEqual(gridOf([], 5), []);
});

test('un servidor nuevo sale con puertos libres', () => {
    assert.deepEqual(freePorts([]), { port: 9600, http: 8081 });
    assert.deepEqual(freePorts([server('a'), server('b', { port: 9601, tcp: 9602, http: 8082 })]), { port: 9603, http: 8083 });
});

test('no se inicia sin plazas o con un puerto ocupado', () => {
    const list = [server('a'), server('b', { port: 9601, http: 8082 }), server('c'), server('d', { clients: 6, port: 9700, http: 8090 })];
    assert.equal(startProblem(list[1], list, ['a']), '');
    assert.match(startProblem(list[2], list, ['a']), /mismo puerto que a/);
    assert.match(startProblem(list[3], list, ['a']), /quedan 5 de 10/);
    assert.deepEqual(sortServers(list, ['c']).map((s) => s.id), ['c', 'a', 'b', 'd']);
});

test('estado, conexión e invitaciones', () => {
    assert.equal(serverState(false).tone, '');
    assert.equal(serverState(true, { http: true, udp: true }).tone, 'live');
    assert.equal(serverState(true, { http: false }).tone, 'wait');
    assert.equal(isOnline(1000, 40_000), true);
    assert.equal(isOnline(1000, 50_000), false);
    assert.equal(isOnline(undefined), false);
    assert.deepEqual(invitesOf(['8.8.8.8', '192.168.1.12'], 8081).map((x) => x.address), ['192.168.1.12:8081']);
});

test('formulario', () => {
    const ok = { name: 'Inercia Día', track: 'monza', clients: 2, port: 1, http: 2, entries: [{ model: 'mod_a' }] };
    assert.equal(formProblem(ok, library), '');
    for (const bad of [{ name: ' ' }, { name: 'a/b' }, { track: 'imola' }, { entries: [{ model: 'x' }] }, { clients: 0 }, { http: 1 }]) assert.ok(formProblem({ ...ok, ...bad }, library), JSON.stringify(bad));
});
