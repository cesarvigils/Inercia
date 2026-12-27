/*
 * api/_lib/auto-laps.js
 *
 * Lap times the simulators record on their own, added to the lap-time sheet.
 *
 *   lapChallenges/{month}  { track, car, trackName, carName }   which laps count that month,
 *                          chosen in the panel (RIGS > TIEMPOS A RESULTADOS)
 *   lapTimes/{id}          { month, track, car, name, ms }      each driver's best clean lap,
 *                          written by the Assetto Corsa server agent (admin branch, agent/laps.py)
 *
 * month is "2027-01", in Honduras time. If Firestore fails, the sheet still shows.
 */

import { normalizeDriverName } from '../../lib/driver-name.js';

export function formatLap(ms) {
  const seconds = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
  return `${Math.floor(ms / 60000)}:${seconds}.${String(ms % 1000).padStart(3, '0')}`;
}

/* One row per driver: the sheet's row (gender, team) with whichever time is faster. */
export function mergeLaps(drivers, laps) {
  const best = new Map();
  for (const lap of laps) {
    const key = normalizeDriverName(lap.name);
    if (key && Number.isInteger(lap.ms) && lap.ms > 0 && !(best.get(key)?.ms <= lap.ms)) best.set(key, lap);
  }

  const seen = new Set();
  const rows = drivers.map((driver) => {
    const key = normalizeDriverName(driver.name);
    seen.add(key);
    const lap = best.get(key);
    if (!lap || (driver.ms !== null && driver.ms <= lap.ms)) return driver;
    return { ...driver, ms: lap.ms, timeStr: formatLap(lap.ms) };
  });

  // Known only from the simulators: no gender or team, so they show under TODOS.
  const next = drivers.reduce((max, d) => Math.max(max, d.rowOrder), -1) + 1;
  const added = [...best].filter(([key]) => !seen.has(key)).map(([, lap], i) => ({
    name: lap.name, gender: null, team: false, timeStr: formatLap(lap.ms), ms: lap.ms, rowOrder: next + i
  }));

  return [...rows, ...added];
}

/* { '2027-01': { trackName, carName, laps } }; empty when there is none or Firestore fails. */
export async function readChallenges(months = null, db = null) {
  try {
    db ??= (await import('./firebase-admin.js')).adminDb;
    const challenges = db.collection('lapChallenges');
    const docs = months
      ? await Promise.all(months.map((month) => challenges.doc(month).get()))
      : (await challenges.get()).docs;

    const found = await Promise.all(docs.filter((doc) => doc.exists).map(async (doc) => {
      const { track, car, trackName, carName } = doc.data();
      const laps = await db.collection('lapTimes').where('month', '==', doc.id).get();
      return [doc.id, {
        trackName: trackName || track,
        carName: carName || car,
        laps: laps.docs.map((lap) => lap.data()).filter((lap) => lap.track === track && lap.car === car)
      }];
    }));
    return Object.fromEntries(found);
  } catch (error) {
    console.error('[standings] No se pudieron leer los tiempos automáticos:', error);
    return {};
  }
}
