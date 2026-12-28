import test from 'node:test';
import assert from 'node:assert/strict';
import { afterWrongPin, bookingToday, cardCode, createScanner, fromLocalInput, isIncomplete, isSameVisit, nextStaffMove, pinProblem, shiftProblem, timeline, toLocalInput, waitLabel } from '../js/access-logic.js';

const at = fromLocalInput;
const NOW = at('2026-12-28T15:00');

test('cardCode: 10 dígitos, con sus ceros', () => {
    assert.equal(cardCode('0012345678\n'), '0012345678');
    assert.equal(cardCode('12345'), null);
    assert.equal(cardCode('00123456789'), null);
});

test('scanner: junta la lectura y descarta teclas sueltas', () => {
    const codes = [];
    const s = createScanner((c) => codes.push(c));
    let t = 1000;
    const type = (text) => [...text].forEach((k) => s.push(k, (t += 5)));
    type('99');
    t += 2000;
    type('0012345678');
    s.push('Enter', (t += 5));
    type('0012345678');
    s.push('Enter', (t += 5));
    type('123');
    s.push('Enter', (t += 5));
    assert.deepEqual(codes, ['0012345678', '0012345678']);
});

test('pinProblem', () => {
    assert.equal(pinProblem('4826'), '');
    for (const bad of ['482', '48261', 'abcd', '1111', '1234', '4321']) assert.notEqual(pinProblem(bad), '', bad);
});

test('cinco PIN equivocados bloquean 5 minutos', () => {
    let r = {};
    for (let i = 0; i < 4; i += 1) r = afterWrongPin(r, NOW);
    assert.equal(r.left, 1);
    r = afterWrongPin(r, NOW);
    assert.equal(r.lockedUntil, NOW + 300000);
});

test('nextStaffMove: entrada, salida y repetida', () => {
    assert.equal(nextStaffMove([], NOW).type, 'in');
    const open = { id: 'a', inAt: at('2026-12-28T13:00'), outAt: null };
    assert.equal(nextStaffMove([open], NOW).shift.id, 'a');
    assert.deepEqual(nextStaffMove([{ inAt: NOW - 30000, outAt: null }], NOW), { type: 'repeat', last: 'in' });
    assert.deepEqual(nextStaffMove([{ inAt: at('2026-12-28T13:00'), outAt: NOW - 30000 }], NOW), { type: 'repeat', last: 'out' });
    assert.equal(nextStaffMove([{ inAt: at('2026-12-28T09:00'), outAt: at('2026-12-28T12:00') }], NOW).type, 'in');
});

test('un turno olvidado ayer no se cierra hoy; cerrar pasada la medianoche sí', () => {
    const yesterday = { inAt: at('2026-12-27T20:00'), outAt: null };
    assert.equal(isIncomplete(yesterday, at('2026-12-28T09:00')), true);
    assert.equal(nextStaffMove([yesterday], at('2026-12-28T09:00')).type, 'in');
    assert.equal(nextStaffMove([yesterday], at('2026-12-28T00:40')).type, 'out');
});

test('shiftProblem', () => {
    const ok = { inAt: at('2026-12-28T09:00'), outAt: at('2026-12-28T12:00'), now: NOW };
    assert.equal(shiftProblem(ok), '');
    assert.notEqual(shiftProblem({ ...ok, outAt: at('2026-12-28T08:00') }), '');
    assert.notEqual(shiftProblem({ ...ok, outAt: at('2026-12-28T18:00') }), '');
    assert.notEqual(shiftProblem({ ...ok, inAt: NaN }), '');
    assert.notEqual(shiftProblem({ ...ok, others: [{ inAt: at('2026-12-28T11:00'), outAt: null }] }), '');
    assert.equal(shiftProblem({ ...ok, others: [{ inAt: at('2026-12-26T11:00'), outAt: null }] }), '');
});

test('bookingToday: la próxima, no la que terminó ni la de otro', () => {
    const r = (id, time, extra = {}) => ({ id, uid: 'u', date: '2026-12-28', time, duration: 1, status: 'approved', ...extra });
    const list = [r('fin', '13:00'), r('luego', '18:00'), r('ya', '16:00'), r('no', '15:00', { status: 'cancelled' }), r('otro', '15:00', { uid: 'x' })];
    const found = bookingToday(list, 'u', NOW);
    assert.equal(found.reservation.id, 'ya');
    assert.equal(found.startsIn, 60);
    assert.equal(bookingToday([], 'u', NOW), null);
    assert.equal(waitLabel(65), 'en 1 h 5 min');
    assert.equal(waitLabel(0), 'ya empezó');
});

test('misma visita dentro de la hora; lista ordenada y filtrada', () => {
    assert.equal(isSameVisit([{ at: NOW - 50 * 60000 }], NOW), true);
    assert.equal(isSameVisit([{ at: NOW - 70 * 60000 }], NOW), false);
    const rows = timeline([{ id: 's', name: 'Ana', inAt: 1, outAt: 5 }], [{ name: 'Luis', at: 3 }]);
    assert.deepEqual(rows.map((x) => x.type), ['out', 'visit', 'in']);
    assert.equal(timeline([], [{ name: 'Luis', at: 3 }], { text: 'ana' }).length, 0);
    assert.equal(toLocalInput(at('2026-12-28T14:05')), '2026-12-28T14:05');
});
