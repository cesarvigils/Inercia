// Tarjeta BOT, indicadores de WhatsApp por reserva y ajustes del bot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { botStatusView } from '../js/bot-status.js';
import {
  BOT_CONFIG_DEFAULTS,
  buildBotConfigPayload,
  canRetry,
  failedMessages,
  formatUptime,
  healthRows,
  readBotConfig,
  retryUpdate,
  outageRows,
  sparkline,
  updateSummary,
  whatsappChips
} from '../js/bot-panel-logic.js';

const NOW = Date.parse('2026-12-05T18:00:00Z');
const at = (minutesAgo) => ({ toMillis: () => NOW - minutesAgo * 60000 });

test('estado: QR, conectando y apagado a propósito', () => {
  assert.equal(botStatusView({ lastSeen: at(0), whatsappState: 'qr', whatsapp: false }, NOW).label, 'BOT: ESCANEAR QR');
  assert.equal(botStatusView({ lastSeen: at(0), whatsappState: 'connecting', whatsapp: false }, NOW).state, 'warn');
  assert.equal(botStatusView({ lastSeen: at(1), whatsappState: 'stopped', whatsapp: false }, NOW).label, 'BOT APAGADO');
  assert.equal(botStatusView({ lastSeen: at(1), whatsappState: 'connected', whatsapp: true }, NOW).state, 'ok');
  // Un latido viejo gana sobre cualquier estado.
  assert.match(botStatusView({ lastSeen: at(30), whatsappState: 'connected', whatsapp: true }, NOW).label, /BOT APAGADO · hace 30 min/);
});

test('salud: números legibles y N/D cuando falta algo', () => {
  const rows = Object.fromEntries(healthRows({
    cpuLoad: 12.4, cores: 8, cpuTemp: 55.4, ramUsed: 4 * 1024 ** 3, ramTotal: 16 * 1024 ** 3, botRss: 0.25 * 1024 ** 3,
    gpu: { name: 'RTX 3060', vramTotalMb: 12288, vramUsedMb: 1536, tempC: 47.6 }
  }));
  assert.equal(rows.CPU, '12% · 8 núcleos');
  assert.equal(rows['TEMP. CPU'], '55 °C');
  assert.equal(rows.RAM, '4.0 GB / 16.0 GB (25%)');
  assert.equal(rows['RAM DEL BOT'], '0.3 GB');
  assert.equal(rows.VRAM, '1.5 / 12.0 GB (13%)');
  assert.equal(rows.GPU, 'RTX 3060 · 48 °C');

  const empty = Object.fromEntries(healthRows({ cpuLoad: null, cpuTemp: null, gpu: { name: 'Intel', vramTotalMb: 1024, vramUsedMb: null } }));
  assert.equal(empty.CPU, 'N/D');
  assert.equal(empty['TEMP. CPU'], 'N/D');
  assert.equal(empty.VRAM, '1.0 GB (uso N/D)');
  assert.equal(Object.fromEntries(healthRows(null)).GPU, 'N/D');
});

test('tiempo encendido', () => {
  assert.equal(formatUptime(NOW - 5 * 60000, NOW), '5 min');
  assert.equal(formatUptime(NOW - 125 * 60000, NOW), '2 h 5 min');
  assert.equal(formatUptime(NOW - (26 * 60 + 3) * 60000, NOW), '1 día 2 h');
  assert.equal(formatUptime(null, NOW), 'N/D');
});

test('gráfico: escala, orden y huecos', () => {
  assert.equal(sparkline([], 'cpu'), null);
  assert.equal(sparkline([{ t: 1, cpu: null }], 'cpu'), null);

  const line = sparkline([{ t: 3, cpu: 50 }, { t: 1, cpu: 0 }, { t: 2, cpu: null }, { t: 5, cpu: 100 }], 'cpu', { width: 100, height: 50 });
  assert.equal(line.last, 100);
  const points = line.path.slice(1).split(' L').map((pair) => pair.split(',').map(Number));
  assert.equal(points.length, 3, 'salta el punto sin dato');
  assert.deepEqual(points[0], [2, 48], 'primero el más viejo, abajo');
  assert.deepEqual(points.at(-1), [98, 2], 'el último arriba a la derecha');

  // Temperaturas arriba de 100 no se salen del gráfico.
  const hot = sparkline([{ t: 1, temp: 90 }, { t: 2, temp: 120 }], 'temp', { width: 100, height: 50 });
  assert.ok(hot.path.split(' L').every((pair) => Number(pair.replace('M', '').split(',')[1]) >= 2));

  assert.match(sparkline([{ t: 1, cpu: 40 }], 'cpu', { width: 100, height: 50 }).path, /^M0,[\d.]+ L100(\.0)?,/);
});

const reservation = (overrides = {}) => ({
  id: 'r1', code: 'INR-1', date: '2026-12-10', time: '15:00', status: 'approved',
  customer: { name: 'Ana', phone: '9999-8888' }, ...overrides
});

test('chips de WhatsApp: solo los que existen, en orden, con el motivo', () => {
  assert.deepEqual(whatsappChips(reservation()), []);

  const chips = whatsappChips(reservation({
    confirmation: { whatsapp: {
      thanksStatus: 'pending', approvedStatus: 'failed', approvedStatusError: 'el número no tiene WhatsApp',
      pendingStatus: 'sent', pdfStatus: 'sent', reminderStatus: 'sending', updateStatus: 'raro'
    } }
  }));
  assert.deepEqual(chips.map((chip) => [chip.label, chip.state]), [
    ['RECIBIDA', 'sent'], ['CONFIRMADA', 'failed'], ['PDF', 'sent'], ['ACTUALIZADA', 'pending'], ['RECORDATORIO', 'sending'], ['GRACIAS', 'pending']
  ]);
  assert.equal(chips[1].title, 'CONFIRMADA: falló — el número no tiene WhatsApp');
});

test('fallidos: desde ayer, ordenados, y si se pueden reintentar', () => {
  const list = failedMessages([
    reservation({ id: 'old', date: '2026-12-03', confirmation: { whatsapp: { approvedStatus: 'failed' } } }),
    reservation({ id: 'b', date: '2026-12-08', confirmation: { whatsapp: { approvedStatus: 'failed', approvedStatusError: 'x' } } }),
    reservation({ id: 'a', date: '2026-12-04', status: 'pending', confirmation: { whatsapp: { pendingStatus: 'failed', reminderStatus: 'failed' } } }),
    reservation({ id: 'ok', confirmation: { whatsapp: { approvedStatus: 'sent' } } }),
    reservation({ id: 'pdf', confirmation: { whatsapp: { pdfStatus: 'failed' } } })
  ], '2026-12-05');

  assert.deepEqual(list.map((item) => `${item.reservation.id}:${item.field}`), ['a:pendingStatus', 'a:reminderStatus', 'b:approvedStatus']);
  assert.equal(list[0].retryable, true);
  assert.equal(list[1].retryable, false, 'un recordatorio ya no se reintenta');
  assert.equal(list[2].error, 'x');
  assert.equal(list[0].error, 'Sin detalle');

  assert.equal(canRetry(reservation({ status: 'approved' }), 'pendingStatus'), false, 'ya se aprobó');
  assert.equal(canRetry(reservation({ status: 'approved' }), 'updateStatus'), true);
  assert.equal(failedMessages(null, '2026-12-05').length, 0);
});

test('reintentar: vuelve a pending y borra los rastros del fallo', () => {
  assert.deepEqual(retryUpdate('approvedStatus'), {
    set: { 'confirmation.whatsapp.approvedStatus': 'pending' },
    remove: [
      'confirmation.whatsapp.approvedStatusError',
      'confirmation.whatsapp.approvedStatusAttempts',
      'confirmation.whatsapp.approvedStatusRetryAt',
      'confirmation.whatsapp.approvedStatusFailedAt',
      'confirmation.whatsapp.approvedStatusClaimedAt'
    ]
  });
  assert.ok(retryUpdate('updateStatus').remove.includes('confirmation.whatsapp.updateFailedKey'));
});

test('ajustes del bot: lectura con defaults y rangos', () => {
  assert.deepEqual(readBotConfig(undefined), BOT_CONFIG_DEFAULTS);
  const config = readBotConfig({
    reminders: { enabled: false, minutesBefore: 5 },
    thanks: { minutesAfter: '45' },
    autoReply: { minutes: null },
    tomorrowSummary: { time: '7:00' },
    pendingNudge: 'roto'
  });
  assert.deepEqual(config.reminders, { enabled: false, minutesBefore: 15 });
  assert.equal(config.thanks.minutesAfter, 45);
  assert.equal(config.autoReply.minutes, 5);
  assert.equal(config.tomorrowSummary.time, '20:00');
  assert.deepEqual(config.pendingNudge, BOT_CONFIG_DEFAULTS.pendingNudge);
  // No comparte objetos con los defaults (editar uno no cambia el otro).
  config.reminders.enabled = true;
  assert.equal(BOT_CONFIG_DEFAULTS.reminders.enabled, true);
  assert.notEqual(readBotConfig({}).reminders, BOT_CONFIG_DEFAULTS.reminders);
});

test('ajustes del bot: guardar valida cada número y la hora', () => {
  const form = {
    reminders: { enabled: true, minutesBefore: '120' },
    thanks: { enabled: false, minutesAfter: '30' },
    autoReply: { enabled: true, minutes: '5' },
    pendingNudge: { enabled: true, minutes: '30' },
    tomorrowSummary: { enabled: true, time: '20:30' },
    quietHours: { enabled: true, start: '22:00', end: '07:00' },
    selfService: { enabled: false }
  };
  assert.deepEqual(buildBotConfigPayload(form).payload, {
    reminders: { enabled: true, minutesBefore: 120 },
    thanks: { enabled: false, minutesAfter: 30, reviewUrl: '' },
    autoReply: { enabled: true, minutes: 5 },
    pendingNudge: { enabled: true, minutes: 30 },
    tomorrowSummary: { enabled: true, time: '20:30' },
    quietHours: { enabled: true, start: '22:00', end: '07:00' },
    selfService: { enabled: false }
  });

  const bad = (patch) => buildBotConfigPayload({ ...form, ...patch }).error;
  assert.match(bad({ reminders: { enabled: true, minutesBefore: '10' } }), /recordatorio.*entre 15 y 1440/i);
  assert.match(bad({ thanks: { enabled: true, minutesAfter: '' } }), /agradecimiento/i);
  assert.match(bad({ autoReply: { enabled: true, minutes: '2.5' } }), /respuesta automática/i);
  assert.match(bad({ pendingNudge: { enabled: true, minutes: '9999' } }), /pendientes/i);
  assert.match(bad({ tomorrowSummary: { enabled: true, time: '' } }), /hora válida/);
  assert.match(bad({ quietHours: { enabled: true, start: '', end: '07:00' } }), /silencio/i);
  assert.match(bad({ quietHours: { enabled: true, start: '07:00', end: '07:00' } }), /misma hora/);
});

test('ajustes del bot: horas de silencio y "mi reserva" se leen con defaults', () => {
  assert.deepEqual(readBotConfig({}).quietHours, { enabled: true, start: '22:00', end: '07:00' });
  assert.deepEqual(readBotConfig({ quietHours: { enabled: false, start: '23:30', end: '6:00' } }).quietHours, { enabled: false, start: '23:30', end: '07:00' });
  assert.deepEqual(readBotConfig({ selfService: { enabled: false } }).selfService, { enabled: false });
});

test('tarjeta BOT: estado de actualizaciones', () => {
  const now = Date.parse('2026-12-12T20:00:00Z');
  assert.equal(updateSummary(undefined, now), null, 'bot viejo: sin datos');
  assert.deepEqual(updateSummary({ state: 'up_to_date', current: '3.4.0', latest: '3.4.0', checkedAt: now - 5 * 60000 }, now), {
    tone: 'ok', label: 'Al día', detail: 'instalada v3.4.0 · revisado hace 5 min', reason: ''
  });
  const retry = updateSummary({ state: 'retry', current: '3.3.2', latest: '3.4.0', checkedAt: now, reason: 'Sin conexión con GitHub (EHOSTUNREACH).' }, now);
  assert.equal(retry.tone, 'warn');
  assert.match(retry.detail, /en GitHub v3\.4\.0/);
  assert.match(retry.reason, /EHOSTUNREACH/);
  assert.equal(updateSummary({ state: 'blocked', reason: 'hay archivos cambiados a mano' }, now).tone, 'error');
});

test('tarjeta BOT: caídas, la más reciente primero, con la que sigue abierta', () => {
  const now = Date.parse('2026-12-12T20:00:00Z');
  const rows = outageRows([
    { kind: 'whatsapp', start: now - 3 * 3600000, end: now - 3 * 3600000 + 7 * 60000, minutes: 7, caughtUp: 2 },
    { kind: 'firebase', start: now - 10 * 60000, end: null },
    { kind: 'bot', start: now - 26 * 3600000, end: now - 24 * 3600000, minutes: 125 },
    { kind: 'raro' }
  ], now);
  assert.deepEqual(rows.map((row) => row.label), ['Firebase sin conexión', 'WhatsApp desconectado', 'Bot apagado o sin internet']);
  assert.equal(rows[0].ongoing, true);
  assert.match(rows[0].detail, /10 min, sigue/);
  assert.equal(rows[1].detail, '7 min · 2 mensajes al volver');
  assert.equal(rows[2].detail, '2 h 5 min');
  assert.deepEqual(outageRows(null), []);
});

test('ajustes del bot: el link de la reseña solo se guarda si es https', () => {
  assert.equal(readBotConfig({}).thanks.reviewUrl, '');
  assert.equal(readBotConfig({ thanks: { reviewUrl: 'javascript:alert(1)' } }).thanks.reviewUrl, '');
  const form = (reviewUrl) => {
    const base = readBotConfig({});
    return buildBotConfigPayload({ ...base, thanks: { ...base.thanks, reviewUrl } });
  };
  assert.equal(form(' https://g.page/r/abc/review ').payload.thanks.reviewUrl, 'https://g.page/r/abc/review');
  assert.equal(form('').payload.thanks.reviewUrl, '');
  assert.match(form('g.page/r/abc').error, /https/);
});
