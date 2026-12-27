/*
 * api/_lib/reservations.js
 *
 * Core booking rules and pricing logic shared by the reservation API
 * routes (api/reservations/*.js) and the PayPal checkout flow
 * (api/_lib/paypal-reservation.js). This file is intentionally dense
 * (many one-line functions) — read this header before editing anything
 * below, since the logic is easy to misread at a glance.
 *
 * All times are handled in the TZ timezone (America/Tegucigalpa), NOT
 * server-local time or UTC, because Vercel serverless functions can run
 * in any region.
 *
 * Exports, in the order they appear below:
 *   - TZ                    IANA timezone used for all date/time math.
 *   - DEFAULT_CONFIG        Fallback booking rules (hours, prices, booking
 *                           window, late-booking penalty, payment methods)
 *                           used when Firestore doc settings/reservations
 *                           doesn't exist yet or is missing a field.
 *   - merge(a, b)           Shallow-merges DEFAULT_CONFIG with whatever is
 *                           stored in Firestore, merging the nested
 *                           prices/hours/lateBooking/payment objects too
 *                           (so Firestore only needs to override the fields
 *                           it cares about).
 *   - getConfig()           Reads settings/reservations from Firestore and
 *                           returns it merged with DEFAULT_CONFIG. Call this
 *                           instead of reading DEFAULT_CONFIG directly.
 *   - hm(s)                 Converts an "HH:MM" string to minutes since
 *                           midnight (e.g. "10:30" -> 630).
 *   - localParts(date)      Breaks a JS Date into { date, minutes, weekday }
 *                           as seen in the TZ timezone (date = "YYYY-MM-DD",
 *                           minutes = minutes since midnight, weekday =
 *                           0=Sun..6=Sat). Used to know "now" in local time.
 *   - dateDay(dateStr)      Returns the day-of-week (0=Sun..6=Sat) for a
 *                           "YYYY-MM-DD" string, treated as a calendar date
 *                           (not affected by timezone shifts).
 *   - dateDiff(a, b)        Number of whole days between two "YYYY-MM-DD"
 *                           dates (b - a).
 *   - validateWhen(...)     The main booking-window validator: checks the
 *                           date/time format, duration bounds, that the
 *                           booking falls inside the allowed booking window
 *                           (config.bookingWindowDays), that it fits within
 *                           that day's opening hours, and that it's made
 *                           far enough in advance (config.minLeadMinutes).
 *                           Throws a `bad()` error (400) on any violation.
 *                           Returns { start, end, lead } in minutes.
 *   - bad(message, status)  Shorthand for creating an Error with an
 *                           HTTP status attached, so api/_lib/http.js's
 *                           fail() can turn it into the right response code.
 *   - getPromotions()       Active promotions from Firestore's `promotions`
 *                           collection, normalized (lib/pricing-engine.js
 *                           reads the old formats too), cached briefly. The
 *                           price itself is lib/pricing-engine.js's
 *                           priceBooking(), called by api/_lib/booking-pricing.js.
 *   - getActiveRigs()       Reads the `rigs` collection (active, non-maintenance
 *                           only), cached briefly — see CACHE below.
 *   - getActiveLockdowns(date), findOverlappingLockdown(lockdowns, start, end)
 *                           Admin-configured booking blackout windows
 *                           (collection `availabilityLockdowns`). Previously
 *                           only enforced in the read-only availability
 *                           endpoint (api/reservations/availability.js), which
 *                           meant a lockdown never actually stopped a booking
 *                           from being created directly — it only made the UI
 *                           grey out the slot. Both reservation-creation paths
 *                           now call these too, so a lockdown is enforced at
 *                           the one place that actually matters: the write.
 *   - slotIds(...)          Generates the list of per-30-minutes (or
 *                           whatever slotMinutes is) lock document IDs for
 *                           a rig over a date/time range. These IDs are used
 *                           as Firestore document IDs in `reservationLocks`
 *                           to prevent double-booking the same rig/slot.
 *   - isLockActive(snapshot) Whether a reservationLocks doc snapshot still
 *                           blocks its slot, i.e. it exists AND its
 *                           `expiresAt` (if any) hasn't passed yet. Used by
 *                           getLockedSlotIds() and by the transaction-based
 *                           lock checks in api/reservations/create.js and
 *                           api/_lib/paypal-reservation.js, so an abandoned
 *                           checkout's lock stops blocking new bookings once
 *                           it expires instead of blocking that slot forever.
 *   - getLockedSlotIds(date) All reservationLocks doc IDs for one date, in a
 *                           single range query on the document ID itself
 *                           (IDs are `${date}_${HHMM}_${rigId}`), instead of
 *                           one getAll() per candidate hour/rig. Used by
 *                           api/reservations/calendar.js to build a whole
 *                           booking window's per-day/per-hour availability
 *                           in one pass instead of N Firestore round trips.
 *   - minutesToTime(minutes) Inverse of hm(): 630 -> "10:30".
 *   - addDays(dateStr, n)   "YYYY-MM-DD" + n days -> "YYYY-MM-DD".
 *   - code()                Generates a short human-readable reservation
 *                           code like "IN-240615-A1B2C3".
 *   - expiresAt(date, time) Returns a Firestore Timestamp ~6 hours after the
 *                           given local date/time, used to auto-expire
 *                           stale/unconfirmed reservations.
 */

import crypto from 'node:crypto';
import { Timestamp, FieldPath, FieldValue } from 'firebase-admin/firestore';
import { adminDb } from './firebase-admin.js';
import { formatHourRange, hoursOn } from '../../lib/time.js';
import { normalizePromo } from '../../lib/pricing-engine.js';

export const TZ = 'America/Tegucigalpa';
const DEFAULT_CONFIG = {
  bookingWindowDays: 10, minLeadMinutes: 30, minDurationHours: 1, maxDurationHours: 8, slotMinutes: 30,
  prices: { standard: 200, premium: 400 },
  // Lunes cerrado (sin entrada = cerrado, ver validateWhen/getConfig).
  // Martes a viernes 14:00-21:00, sábado y domingo 12:00-21:00.
  hours: { 0: ['12:00','21:00'], 2: ['14:00','21:00'], 3: ['14:00','21:00'], 4: ['14:00','21:00'], 5: ['14:00','21:00'], 6: ['12:00','21:00'] },
  // Feriados y días sueltos cerrados ('YYYY-MM-DD'). Se pueden cambiar sin
  // publicar el sitio con closedDates en settings/reservations; para cerrar
  // solo unas horas, BLOQUEOS en el panel.
  closedDates: ['2026-12-24'],
  lateBooking: { enabled: true, thresholdMinutes: 60, type: 'percent', value: 0 },
  payment: { bankTransfer: true, card: true, paypal: false, bank: 'BAC', currency: 'HNL', account: '758-610-001', beneficiary: 'Inercia S.A.' }
};
function merge(a,b){ return { ...a, ...b, prices:{...a.prices,...b?.prices}, hours:{...a.hours,...b?.hours}, lateBooking:{...a.lateBooking,...b?.lateBooking}, payment:{...a.payment,...b?.payment} }; }

/*
 * Tiny in-process cache, keyed by string, TTL in ms. Config/rigs/promotions/
 * lockdowns rarely change, but every page load and every availability poll
 * used to re-read them from Firestore on every single request. A warm
 * serverless instance handles many requests before it's recycled, so this
 * cuts most of that repeat-read cost for free — no extra service, no extra
 * moving parts.
 *
 * Important caveat on Vercel specifically: each api/*.js file is bundled and
 * deployed as its OWN isolated serverless function, so this Map is only
 * shared across requests handled by the SAME warm instance of the SAME
 * endpoint — it is NOT a cross-endpoint shared cache (create.js's copy of
 * this module and availability.js's copy each have their own Map). That's
 * still a real, meaningful reduction in reads for any single hot endpoint;
 * just don't expect writing through one endpoint to instantly invalidate
 * another endpoint's cached copy in production (invalidateCache() below IS
 * effective for same-process usage — local dev, tests, or a non-Vercel
 * deploy). Cleared automatically on failure so a transient Firestore error
 * doesn't get cached.
 */
const CACHE_TTL_MS = 60_000;
const cache = new Map();
export function cached(key, loader, ttlMs = CACHE_TTL_MS) {
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.promise;
  const promise = Promise.resolve().then(loader).catch(error => { cache.delete(key); throw error; });
  cache.set(key, { promise, expiresAt: Date.now() + ttlMs });
  return promise;
}

// So an admin write (e.g. api/paypal/settings.js flipping the PayPal kill
// switch) takes effect immediately instead of waiting out CACHE_TTL_MS.
export function invalidateCache(key) { cache.delete(key); }

// Test-only: wipes the whole cache so one test's seeded fake Firestore data
// can't leak into the next test via a still-warm cache entry. Not used by
// any production code path.
export function __clearCacheForTests() { cache.clear(); }

export async function getConfig(){ return cached('config', async () => { const s=await adminDb.doc('settings/reservations').get(); return merge(DEFAULT_CONFIG, s.exists ? s.data() : {}); }); }

/*
 * Whether a `rigs/{id}` document should be bookable right now. This used to
 * be three different, inconsistent checks in three different files:
 *   - getActiveRigs() below (used by the public rig list) only looked at
 *     the boolean `active`/`maintenance` fields via a Firestore `where`
 *     query, with no awareness of a `status` field at all.
 *   - api/_lib/paypal-reservation.js checked the booleans OR
 *     status==='active'/'maintenance', but not status==='disabled'.
 *   - api/reservations/create.js checked only the booleans, no `status`
 *     fallback at all.
 * The admin rig editor (separate `admin` branch) writes a single `status`
 * string field (active/maintenance/disabled) rather than toggling the
 * legacy `active`/`maintenance` booleans, which are only ever set once at
 * rig creation (see scripts/seed.mjs) and never updated afterward. Because
 * getActiveRigs() never looked at `status`, a rig an admin marked as
 * maintenance/disabled kept showing as bookable on the public site
 * indefinitely — this is what actually fixes that, by making `status` (when
 * present) the single source of truth everywhere, with the old booleans
 * only as a fallback for rigs that predate the `status` field.
 */
export function isRigBookable(data){
  if (typeof data.status === 'string') return data.status === 'active';
  return data.active === true && data.maintenance !== true;
}

/*
 * Shared by api/reservations/availability.js and api/reservations/config.js,
 * which used to each run their own near-identical `rigs` query. Fetches the
 * whole (small — a handful of simulators) collection rather than filtering
 * server-side with `where('active','==',true)`, precisely because that
 * boolean field can't be trusted alone (see isRigBookable's comment) — a
 * rig admin-created without ever setting it would otherwise never appear at
 * all, on top of the opposite problem of maintenance/disabled rigs that
 * still have it stuck at `true`.
 */
export async function getActiveRigs(){
  return cached('activeRigs', async () => {
    const snap = await adminDb.collection('rigs').get();
    return snap.docs.map(d=>({id:d.id,...d.data()})).filter(isRigBookable);
  });
}

/*
 * Admin-configured booking blackouts (collection `availabilityLockdowns`,
 * one document per date). See the file header for why every reservation
 * creation path needs to call this, not just the availability check.
 */
export async function getActiveLockdowns(date){
  return cached(`lockdowns:${date}`, async () => {
    const snap = await adminDb.collection('availabilityLockdowns').where('date','==',date).get();
    return snap.docs.map(d=>({id:d.id,...d.data()})).filter(l=>l.active!==false);
  });
}

/* A lockdown with no start or no end closes the whole day (the bot reads it the same way). */
export function findOverlappingLockdown(lockdowns, start, end){
  return lockdowns.find(l => !l.start || !l.end || (start < hm(l.end) && end > hm(l.start)));
}

/*
 * Whether a `reservationLocks/{id}` doc snapshot should still block its slot.
 * A checkout-initiated lock carries `expiresAt` (~CHECKOUT_TTL_MINUTES from
 * when checkout started, see api/_lib/paypal-reservation.js) or, for a
 * confirmed booking, ~6 hours out (see expiresAt() below). Nothing ever read
 * that field before this fix — a lock only ever disappeared via an explicit
 * release/cancel call, so a checkout abandoned any other way (closed tab,
 * crash, network drop, ad-blocker killing the PayPal SDK) left a permanent
 * phantom lock, making that exact rig/date/time look "just reserved" to
 * every future customer forever. Treating an expired lock as inactive
 * (rather than deleting it here, since a plain read shouldn't also be a
 * write) fixes that without needing a cron job.
 */
export function isLockActive(snapshot){
  if (!snapshot.exists) return false;
  const expiry = snapshot.data()?.expiresAt;
  if (expiry && typeof expiry.toMillis === 'function' && expiry.toMillis() < Date.now()) return false;
  return true;
}

/*
 * PayPal is taking the money for this checkout right now
 * (beginPaypalCapture in api/_lib/paypal-reservation.js): it can't be
 * cancelled or replaced until that ends. The limit is a safety net for a
 * function that died halfway.
 */
const CAPTURE_WINDOW_MS = 2 * 60_000;
export function isCapturing(reservation, now = Date.now()){
  const since = Number(reservation?.payment?.capturingAtMs || 0);
  return since > 0 && now - since < CAPTURE_WINDOW_MS;
}

/*
 * Reservation statuses that still own their slots. Anything else
 * (cancelled, rejected, expired, payment_failed, ...) or a reservation doc
 * that no longer exists means the lock pointing at it is an orphan: some
 * path changed or deleted the reservation without deleting its locks.
 * Those orphans used to block the rig until their expiresAt (or forever,
 * for a lock with none), which customers saw as "Uno de esos simuladores
 * acaba de ser reservado" on rigs nobody had booked.
 */
const LIVE_RESERVATION_STATUSES = new Set(['pending', 'approved', 'payment_pending']);

/*
 * Splits lock snapshots into the ones that really block a new booking and
 * the ones held by `uid`'s own unpaid PayPal checkout (ownPendingIds: the
 * reservation ids, for the caller to cancel before taking the slot over).
 * `getAll` is transaction.getAll inside a transaction, adminDb.getAll
 * outside one. A lock without a reservationId is kept as blocking, since
 * nothing tells us whose it is.
 */
export async function findBlockingLocks(lockSnapshots, { getAll, uid = null }){
  /*
   * expiresAt solo vale para el checkout de PayPal sin pagar (15 min). El
   * lock de una reserva pending o approved bloquea hasta que la reserva se
   * cancele o rechace, venza o no su expiresAt: antes, al pagar con PayPal
   * el lock seguía con el vencimiento de 15 min del checkout (nadie lo
   * extendía) y los demás vencían a la HORA DE INICIO de la reserva (el +6
   * de expiresAt() es justo el desfase de Honduras). Pasados esos minutos
   * cualquiera podía reservar encima de una reserva pagada.
   */
  const existing = lockSnapshots.filter(snapshot => snapshot.exists);
  const reservationIds = [...new Set(existing.map(s => s.data()?.reservationId).filter(Boolean))];
  const reservations = new Map();
  if (reservationIds.length) {
    const snaps = await getAll(...reservationIds.map(id => adminDb.doc(`reservations/${id}`)));
    snaps.forEach((snap, i) => reservations.set(reservationIds[i], snap.exists ? snap.data() : null));
  }
  const blocking = [];
  const ownPendingIds = new Set();
  for (const lock of existing) {
    const reservationId = lock.data()?.reservationId;
    if (!reservationId) { if (isLockActive(lock)) blocking.push(lock); continue; }
    const reservation = reservations.get(reservationId);
    if (!reservation || !LIVE_RESERVATION_STATUSES.has(reservation.status)) continue;
    if (reservation.status === 'payment_pending') {
      if (!isLockActive(lock)) continue;
      if (uid && reservation.uid === uid && !isCapturing(reservation)) { ownPendingIds.add(reservationId); continue; }
    }
    blocking.push(lock);
  }
  return { blocking, ownPendingIds: [...ownPendingIds] };
}

/*
 * The lock check both booking paths (api/reservations/create.js and
 * api/_lib/paypal-reservation.js) run inside their transaction before
 * writing their own locks. Throws the 409 when a live booking holds any of
 * the slots, logging which locks and reservations did it so the next
 * report can be traced in Firestore. The customer's own unpaid PayPal
 * checkout on those slots is cancelled instead of blocking them: retrying
 * after closing the PayPal window without onCancel firing (or after a
 * failed capture) used to lock the customer out of their own slot until
 * the checkout's 15 minutes ran out. capture-order.js refuses a
 * reservation that is no longer payment_pending, so that old order can't
 * be paid afterwards.
 */
export async function claimSlots(transaction, lockRefs, uid){
  const lockDocs = lockRefs.length ? await transaction.getAll(...lockRefs) : [];
  const { blocking, ownPendingIds } = await findBlockingLocks(lockDocs, { getAll: (...refs) => transaction.getAll(...refs), uid });
  if (blocking.length) {
    console.warn('[RESERVATION LOCKS] Slot taken:', blocking.map(lock => ({ lock: lock.id, reservationId: lock.data()?.reservationId || null })));
    throw bad('Uno de esos simuladores acaba de ser reservado. Actualizá la disponibilidad.', 409);
  }
  for (const id of ownPendingIds) {
    transaction.update(adminDb.doc(`reservations/${id}`), {
      status: 'cancelled',
      'confirmation.status': 'cancelled',
      'payment.status': 'cancelled',
      updatedAt: FieldValue.serverTimestamp()
    });
  }
}

/*
 * All reservationLocks doc IDs for one date in a single query, using a
 * range scan on the document ID itself (IDs are `${date}_${HHMM}_${rigId}`,
 * see slotIds() below) rather than fetching one specific ref per candidate
 * hour/rig combination. Short TTL (15s, vs the default 60s) because this
 * reflects live booking activity — staleness here directly means showing a
 * customer a slot as open that just got taken.
 */
export async function getLockedSlotIds(date){
  return cached(`locks:${date}`, async () => {
    // Only the fields isLockActive() and findBlockingLocks() look at: the
    // read count is the same, but every lock (and, below, every reservation
    // it points to) used to come back whole, and that download is billed as
    // Firestore egress ($9.63 of the November 2026 bill). The lock and
    // reservation logic itself is unchanged.
    const snap = await adminDb.collection('reservationLocks')
      .select('reservationId', 'expiresAt')
      .orderBy(FieldPath.documentId())
      .startAt(`${date}_`)
      .endAt(`${date}_`)
      .get();
    const { blocking } = await findBlockingLocks(snap.docs, { getAll: (...refs) => adminDb.getAll(...refs, { fieldMask: ['status'] }) });
    return new Set(blocking.map(d => d.id));
  }, 15_000);
}

export function hm(s){ const [h,m]=String(s).split(':').map(Number); return h*60+m; }
export function minutesToTime(minutes){ return `${String(Math.floor(minutes/60)).padStart(2,'0')}:${String(minutes%60).padStart(2,'0')}`; }
export function addDays(dateStr, days){ const [y,m,d]=dateStr.split('-').map(Number); const dt=new Date(Date.UTC(y,m-1,d)); dt.setUTCDate(dt.getUTCDate()+days); return dt.toISOString().slice(0,10); }
export function localParts(date=new Date()) { const p=new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',weekday:'short'}).formatToParts(date); const o=Object.fromEntries(p.map(x=>[x.type,x.value])); return { date:`${o.year}-${o.month}-${o.day}`, minutes:+o.hour*60 + +o.minute, weekday:['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].indexOf(o.weekday) }; }
export function dateDay(dateStr){ const [y,m,d]=dateStr.split('-').map(Number); return new Date(Date.UTC(y,m-1,d,12)).getUTCDay(); }
function dateDiff(a,b){ const [ay,am,ad]=a.split('-').map(Number),[by,bm,bd]=b.split('-').map(Number); return Math.round((Date.UTC(by,bm-1,bd)-Date.UTC(ay,am-1,ad))/86400000); }
export function isRealDate(date){ return /^\d{4}-\d{2}-\d{2}$/.test(date) && addDays(date,0)===date; }

/*
 * Start times go in steps of slotMinutes from opening, like the ones the
 * calendar offers. The lock ids are built from the start time, so 19:17 made
 * ids that never matched the 19:00 booking's and both kept the same rig.
 */
export function assertSlotStart(start, hours, config){
  if((start-hm(hours[0]))%config.slotMinutes!==0) throw bad('Elegí una de las horas de inicio disponibles.');
}
export function validateWhen(date,time,duration,config){
  if(!isRealDate(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw bad('Fecha u hora inválida.');
  duration=Number(duration); if(!Number.isInteger(duration)||duration<config.minDurationHours||duration>config.maxDurationHours) throw bad(`La duración debe ser de ${config.minDurationHours} a ${config.maxDurationHours} horas.`);
  const now=localParts(); const dd=dateDiff(now.date,date); if(dd<0||dd>=config.bookingWindowDays) throw bad(`Solo podés reservar dentro de los próximos ${config.bookingWindowDays} días.`);
  const start=hm(time), end=start+duration*60; const hours=hoursOn(config, date); if(!hours) throw bad('Ese día no está abierto.');
  if(start<hm(hours[0])||end>hm(hours[1])) throw bad(`La reserva debe estar dentro del horario ${formatHourRange(hours[0], hours[1])}`);
  const lead=dd*1440 + start-now.minutes; if(lead<config.minLeadMinutes) throw bad(`La reserva debe hacerse con al menos ${config.minLeadMinutes} minutos de anticipación.`);
  assertSlotStart(start, hours, config);
  return { start, end, lead };
}
export function bad(message,status=400){ return Object.assign(new Error(message),{status,expose:true}); }
export async function getPromotions(){
  return cached('promotions', async () => {
    const snap=await adminDb.collection('promotions').where('active','==',true).get();
    return snap.docs.map(d=>normalizePromo(d.data(), d.id)).filter(Boolean);
  });
}
export function slotIds(date,start,end,slotMinutes,rigId){ const out=[]; for(let m=start;m<end;m+=slotMinutes) out.push(`${date}_${String(Math.floor(m/60)).padStart(2,'0')}${String(m%60).padStart(2,'0')}_${rigId}`); return out; }
export function code(){ return `IN-${new Date().toISOString().slice(2,10).replaceAll('-','')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`; }
export function expiresAt(date,time){ const [y,m,d]=date.split('-').map(Number),[h,mi]=time.split(':').map(Number); return Timestamp.fromDate(new Date(Date.UTC(y,m-1,d,h+6,mi))); }
