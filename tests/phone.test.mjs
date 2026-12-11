import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePhone, validatePhone, formatNational } from '../lib/phone.js';

test('normalizePhone: empty/missing input returns empty string', () => {
  assert.equal(normalizePhone(''), '');
  assert.equal(normalizePhone(null), '');
  assert.equal(normalizePhone(undefined), '');
  assert.equal(normalizePhone('   '), '');
});

test('normalizePhone: bare 8-digit Honduras numbers get country code + dash added', () => {
  assert.equal(normalizePhone('99999999'), '+504 9999-9999');
  assert.equal(normalizePhone('9999-9999'), '+504 9999-9999');
  assert.equal(normalizePhone('9999 9999'), '+504 9999-9999');
});

test('normalizePhone: numbers already carrying the 504 country code are recognized', () => {
  assert.equal(normalizePhone('50499999999'), '+504 9999-9999');
  assert.equal(normalizePhone('+504 9999-9999'), '+504 9999-9999');
  assert.equal(normalizePhone('+504-9999-9999'), '+504 9999-9999');
  assert.equal(normalizePhone('(504) 9999 9999'), '+504 9999-9999');
});

test('normalizePhone: an explicit non-Honduras country code is kept, not discarded', () => {
  assert.equal(normalizePhone('+1 305-555-1234'), '+1 305 555 1234');
  assert.equal(normalizePhone('+13055551234'), '+1 305 555 1234');
});

test('normalizePhone: an unrecognizable shape is returned best-effort, never dropped', () => {
  assert.equal(normalizePhone('123'), '+123');
  assert.equal(normalizePhone('123456789012'), '+123456789012');
});

test('normalizePhone: is idempotent (normalizing an already-normalized number is a no-op)', () => {
  const once = normalizePhone('9999-9999');
  assert.equal(normalizePhone(once), once);
});

test('validatePhone: Honduras without a code, other countries with one', () => {
  assert.deepEqual(
    [validatePhone('9999-9999').value, validatePhone('+504 9999 9999').value, validatePhone('50499999999').value],
    ['+504 9999-9999', '+504 9999-9999', '+504 9999-9999']
  );
  assert.equal(validatePhone('+39 333 123 4567').value, '+39 333 123 4567');
  assert.equal(validatePhone('0039 333 123 4567').value, '+39 333 123 4567');
  assert.equal(validatePhone('+44 07700 900123').value, '+44 7700 900123');
  assert.equal(validatePhone('+502 5555 5555').value, '+502 5555-5555'.replace('-', ' '));
});

test('validatePhone: the picked country is used when there is no "+"', () => {
  assert.equal(validatePhone('305 555 1234', 'US').value, '+1 305 555 1234');
  assert.equal(validatePhone('13055551234', 'US').value, '+1 305 555 1234');
  assert.equal(validatePhone('333 123 4567', 'IT').value, '+39 333 123 4567');
});

test('validatePhone: incomplete numbers are refused with a reason', () => {
  const short = validatePhone('3392099');
  assert.equal(short.ok, false);
  assert.match(short.error, /Honduras tiene 8 dígitos/);
  const italy = validatePhone('+39 2099');
  assert.equal(italy.ok, false);
  assert.match(italy.error, /Italia/);
  assert.equal(validatePhone('').ok, false);
  assert.equal(validatePhone('305 555 1234').ok, false);
});

test('validatePhone: an unlisted "+" code is accepted when E.164 sized', () => {
  assert.equal(validatePhone('+352 621 123 456').value, '+352621123456');
  assert.equal(validatePhone('+352 62').ok, false);
});

test('formatNational: groups digits while typing', () => {
  assert.equal(formatNational('HN', '9999'), '9999');
  assert.equal(formatNational('HN', '99999'), '9999-9');
  assert.equal(formatNational('US', '3055551'), '305 555 1');
});

test('normalizePhone: canonical international output is idempotent', () => {
  for (const raw of ['+1 305 555 1234', '+39 333 123 4567', '+3392099', '9999-9999']) {
    assert.equal(normalizePhone(normalizePhone(raw)), normalizePhone(raw));
  }
});
