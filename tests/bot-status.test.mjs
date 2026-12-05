// Indicador del bot de WhatsApp en el menú del panel.
import test from 'node:test';
import assert from 'node:assert/strict';
import { botStatusView } from '../js/bot-status.js';

const NOW = Date.parse('2026-12-05T18:00:00Z');
const at = (minutesAgo) => ({ toMillis: () => NOW - minutesAgo * 60000 });

test('verde con latido reciente y WhatsApp conectado', () => {
  const view = botStatusView({ lastSeen: at(1), whatsapp: true, version: '3.1.0' }, NOW);
  assert.equal(view.state, 'ok');
  assert.equal(view.label, 'BOT EN LÍNEA');
  assert.match(view.title, /v3\.1\.0/);
});

test('amarillo si el bot corre pero WhatsApp está caído', () => {
  assert.equal(botStatusView({ lastSeen: at(1), whatsapp: false }, NOW).state, 'warn');
});

test('rojo sin latido hace más de 5 minutos, con cuánto hace', () => {
  assert.deepEqual(
    [botStatusView({ lastSeen: at(12), whatsapp: true }, NOW).label, botStatusView({ lastSeen: at(180) }, NOW).label],
    ['BOT APAGADO · hace 12 min', 'BOT APAGADO · hace 3 h']
  );
});

test('rojo si nunca reportó', () => {
  assert.equal(botStatusView(null, NOW).state, 'off');
  assert.equal(botStatusView({}, NOW).label, 'BOT: SIN DATOS');
});

test('sin permiso en las reglas: lo dice en vez de "sin datos"', () => {
  assert.equal(botStatusView({ denied: true }, NOW).label, 'BOT: SIN PERMISO');
});
