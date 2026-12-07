// Lista de cuentas compartida por USUARIOS y NUEVA RESERVA (js/user-directory-logic.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { matchUsers, mergeUsers } from '../js/user-directory-logic.js';

const users = [
  { id: 'u1', name: 'Ana Rivera', email: 'ana@example.com', phone: '+504 9911-2233' },
  { id: 'u2', name: 'Mariana López', email: 'mari@example.com', phone: '9822-3344' },
  { id: 'u3', name: 'José Ángel Paz', email: 'jose@example.com', phone: '' }
];

test('mergeUsers: lo que cambió reemplaza a lo guardado y lo nuevo se suma', () => {
  const merged = mergeUsers(users, [{ id: 'u2', name: 'Mariana L.' }, { id: 'u9', name: 'Nuevo' }]);
  assert.equal(merged.length, 4);
  assert.equal(merged.find((u) => u.id === 'u2').name, 'Mariana L.');
});

test('matchUsers: primero las que empiezan igual, sin tildes, por correo y por teléfono', () => {
  assert.deepEqual(matchUsers(users, 'ana').map((u) => u.id), ['u1', 'u2']);
  assert.deepEqual(matchUsers(users, 'angel').map((u) => u.id), ['u3']);
  assert.deepEqual(matchUsers(users, 'mari@').map((u) => u.id), ['u2']);
  assert.deepEqual(matchUsers(users, '9911').map((u) => u.id), ['u1']);
  assert.deepEqual(matchUsers(users, '22'), [], 'teléfono: al menos 4 dígitos');
  assert.deepEqual(matchUsers(users, 'a'), [], 'al menos 2 letras');
  assert.equal(matchUsers(users, 'example', { limit: 2 }).length, 2);
});
