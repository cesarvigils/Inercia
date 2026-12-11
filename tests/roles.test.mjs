import test from 'node:test';
import assert from 'node:assert/strict';
import { canSeeView, isAdminRole, roleOf } from '../js/roles.js';

test('roleOf: enabled docs give their role; no role means admin', () => {
    assert.equal(roleOf({ enabled: true, role: 'admin' }), 'admin');
    assert.equal(roleOf({ enabled: true, role: 'worker' }), 'worker');
    assert.equal(roleOf({ enabled: true }), 'admin');
});

test('roleOf: disabled, missing or unknown roles have no access', () => {
    assert.equal(roleOf(null), null);
    assert.equal(roleOf({ enabled: false, role: 'admin' }), null);
    assert.equal(roleOf({ enabled: true, role: 'jefe' }), null);
});

test('canSeeView: admin sees every page, worker only RESERVAS, RIGS, SOLICITUDES', () => {
    for (const view of ['reservas', 'ventas', 'usuarios', 'configuracion', 'reembolsos']) {
        assert.equal(canSeeView('admin', view), true);
    }
    assert.deepEqual(
        ['reservas', 'rigs', 'solicitudes', 'ventas', 'usuarios', 'promos', 'reembolsos', 'configuracion', 'actividad'].filter((view) =>
            canSeeView('worker', view)
        ),
        ['reservas', 'rigs', 'solicitudes']
    );
    assert.equal(canSeeView(null, 'reservas'), false);
    assert.equal(isAdminRole('worker'), false);
});
