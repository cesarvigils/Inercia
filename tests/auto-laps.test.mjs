// The simulators' own lap times, merged into the lap-time sheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatLap, mergeLaps, readChallenges } from '../api/_lib/auto-laps.js';

const row = (name, ms, rowOrder, extra = {}) => ({ name, gender: 'M', team: false, timeStr: ms ? formatLap(ms) : null, ms, rowOrder, ...extra });

test('one row per driver, with the faster of the two times', () => {
  const sheet = [row('César Vigil (S)', 90500, 0, { team: true }), row('Ana', null, 1), row('Beto', 80000, 4)];
  const merged = mergeLaps(sheet, [
    { name: 'cesar vigil', ms: 89007 }, { name: 'ANA', ms: 95000 }, { name: 'Beto', ms: 81000 },
    { name: 'Nuevo', ms: 99000 }, { name: 'nuevo', ms: 98000 }, { name: '', ms: 1000 }, { name: 'Roto', ms: 'x' }
  ]);
  assert.deepEqual(merged.map((d) => [d.name, d.timeStr, d.team, d.gender, d.rowOrder]), [
    ['César Vigil (S)', '1:29.007', true, 'M', 0],
    ['Ana', '1:35.000', false, 'M', 1],
    ['Beto', '1:20.000', false, 'M', 4],
    ['nuevo', '1:38.000', false, null, 5]
  ]);
  assert.deepEqual(mergeLaps(sheet, []), sheet);
});

const snap = (id, data) => ({ id, exists: Boolean(data), data: () => data });
const fakeDb = (challenges, laps) => ({
  collection: (name) => name === 'lapChallenges'
    ? { doc: (id) => ({ get: async () => snap(id, challenges[id]) }), get: async () => ({ docs: Object.entries(challenges).map(([id, d]) => snap(id, d)) }) }
    : { where: (_field, _op, month) => ({ get: async () => ({ docs: laps.filter((l) => l.month === month).map((l, i) => snap(String(i), l)) }) }) }
});

test('only laps on the month’s track and car count', async () => {
  const db = fakeDb({ '2027-01': { track: 'monza', car: 'e30', trackName: 'Monza', carName: 'BMW M3 E30' } }, [
    { month: '2027-01', track: 'monza', car: 'e30', name: 'Ana', ms: 1 }, { month: '2027-01', track: 'spa', car: 'e30', name: 'Beto', ms: 2 },
    { month: '2027-01', track: 'monza', car: 'mx5', name: 'Caro', ms: 3 }, { month: '2026-12', track: 'monza', car: 'e30', name: 'Dani', ms: 4 }
  ]);
  const found = await readChallenges(['2027-01', '2026-12'], db);
  assert.deepEqual(Object.keys(found), ['2027-01']);
  assert.equal(found['2027-01'].carName, 'BMW M3 E30');
  assert.deepEqual(found['2027-01'].laps.map((l) => l.name), ['Ana']);
  assert.deepEqual(Object.keys(await readChallenges(null, db)), ['2027-01']);
});

test('Firestore down: no automatic times, and no error for the visitor', async (t) => {
  t.mock.method(console, 'error', () => {});
  assert.deepEqual(await readChallenges(null, { collection: () => { throw new Error('down'); } }), {});
});

test('standings: a month with a challenge shows before its tab exists', async (t) => {
  const db = fakeDb({ '2027-01': { track: 'monza', car: 'e30', trackName: 'Monza', carName: 'BMW M3 E30' } },
    [{ month: '2027-01', track: 'monza', car: 'e30', name: 'Ana', ms: 83456 }]);
  t.mock.module('../api/_lib/firebase-admin.js', { namedExports: { adminDb: db, adminAuth: {} } });
  const { default: handler } = await import('../api/standings.js?auto');
  Object.assign(process.env, { SPREADSHEET_ID: 'sheet', GOOGLE_SHEETS_API_KEY: 'key' });
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 10, 12) });
  let title = '12. Diciembre Imola';
  t.mock.method(globalThis, 'fetch', async (url) => {
    const rows = [['Ana (S)', '', '', 'F', '', '1:30.000']];
    const body = !String(url).includes('/values') ? { sheets: [{ properties: { title } }] }
      : String(url).includes('batchGet') ? { valueRanges: [{ values: rows }] } : { values: rows };
    return { ok: true, json: async () => body };
  });
  const get = async (query, ip) => {
    const res = { setHeader() {}, status() { return this; }, json(data) { this.body = data; return this; } };
    await handler({ method: 'GET', query, headers: {}, socket: { remoteAddress: ip } }, res);
    return res.body;
  };

  const now = await get({}, '10.0.0.1');
  assert.deepEqual([now.month, now.year, now.circuito, now.auto], ['Enero', 2027, 'Monza', 'BMW M3 E30']);
  assert.deepEqual(now.drivers.map((d) => [d.name, d.timeStr]), [['Ana', '1:23.456']]);

  const all = await get({ scope: 'all' }, '10.0.0.2');
  assert.deepEqual(all.tabs.map((x) => [x.title, x.drivers[0].timeStr]), [['1. Enero Monza', '1:23.456'], ['12. Diciembre Imola', '1:30.000']]);

  title = '1. Enero Monza GP';
  const merged = await get({}, '10.0.0.3');
  assert.equal(merged.circuito, 'Monza GP');
  assert.deepEqual(merged.drivers.map((d) => [d.name, d.timeStr, d.gender]), [['Ana (S)', '1:23.456', 'F']]);
});
