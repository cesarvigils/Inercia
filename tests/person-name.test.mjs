import assert from 'node:assert/strict';
import test from 'node:test';
import { hasFullName, splitName, validateNames } from '../lib/person-name.js';

test('acepta nombres de verdad', () => {
    for (const [first, last] of [['Ana', 'Paz'], ['María José', 'Hernández López'], ['Juan', 'de la Cruz'], ['Óscar', 'Núñez'], ['Anne-Marie', "O'Connor"], ['Li', 'Wu'], ['Carlos A.', 'Zúniga'], ['Juan', 'Santos']]) {
        const result = validateNames(` ${first}  `, last);
        assert.equal(result.ok, true, `${first} ${last}: ${result.error}`);
        assert.equal(result.value, `${first} ${last}`);
        assert.equal(hasFullName(result.value), true);
    }
});

test('rechaza sin apellido, iniciales, relleno, números y repetidos', () => {
    for (const last of ['', ' ', 'P', 'P.', 'xx', 'aaaa', 'de la', 'Apellido', 'sin apellido', 'López2', '123', '.', '😀', 'ana', 'asdf']) {
        const result = validateNames('Ana', last);
        assert.equal(result.ok, false, last);
        assert.equal(result.field, 'last', last);
        assert.ok(result.error);
    }
    assert.equal(validateNames('', 'Paz').field, 'first');
    assert.equal(validateNames('4na', 'Paz').field, 'first');
    assert.equal(validateNames('A'.repeat(1) + 'b'.repeat(70), 'Hernández López').ok, false);
});

test('cuentas que ya existen', () => {
    for (const name of ['Ana', 'Ana P.', 'Ana Ana', 'Juan de la', '', null, undefined, 'Ana  ']) assert.equal(hasFullName(name), false, String(name));
    assert.deepEqual(splitName('Ana'), { first: 'Ana', last: '' });
    assert.deepEqual(splitName('Ana Paz'), { first: 'Ana', last: 'Paz' });
    assert.deepEqual(splitName('Juan Pérez López'), { first: 'Juan', last: 'Pérez López' });
    assert.deepEqual(splitName('María José Paz Cruz'), { first: 'María José', last: 'Paz Cruz' });
    assert.deepEqual(splitName(null), { first: '', last: '' });
});
