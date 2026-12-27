// The countdown and the invitation of /reserva (js/booking-countdown.js,
// js/booking-story.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { countdown } from '../js/booking-countdown.js';
import { inviteText } from '../js/booking-story.js';

const HOUR = 3_600_000;
const start = Date.UTC(2027, 0, 5, 20);
const end = start + 2 * HOUR;
const at = (before) => countdown(start, end, start - before);

test('the countdown goes to the start, then to the end, then stops', () => {
    assert.deepEqual(at(4 * 24 * HOUR + 13 * HOUR + 42 * 60_000 + 8000), { label: 'Faltan', clock: '4 días 13:42:08' });
    assert.deepEqual(at(25 * HOUR), { label: 'Falta', clock: '1 día 01:00:00' });
    assert.equal(at(24 * HOUR).clock, '1 día 00:00:00');
    assert.equal(at(24 * HOUR - 1000).clock, '23:59:59');
    assert.equal(at(1).clock, '0:00:01');
    assert.deepEqual(at(0), { label: 'Estás en pista. Te quedan', clock: '2:00:00' });
    assert.equal(at(-2 * HOUR + 500).clock, '0:00:01');
    assert.equal(at(-2 * HOUR), null);
});

test('the invitation says when and nothing private', () => {
    const text = inviteText({ when: 'jueves 31 de diciembre', hours: '2:00 a 4:00 p. m.' });
    assert.match(text, /el jueves 31 de diciembre, de 2:00 a 4:00 p\. m\. ¿Venís/);
    assert.doesNotMatch(text, /IN-|L \d/);
});
