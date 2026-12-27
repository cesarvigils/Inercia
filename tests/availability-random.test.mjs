/*
 * The hours and simulators the booking page offers, checked against a
 * separate minute-by-minute calculation in hundreds of random situations
 * (opening hours, bookings, cancelled bookings, lockdowns, time of day),
 * and random real bookings that must never overlap. The random numbers come
 * from a fixed seed, so a failure can be repeated.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeFirestore, createFakeReqRes, mockFirebaseAdmin } from './helpers/fake-firestore.mjs';

const fake = createFakeFirestore({});
mock.module('../api/_lib/firebase-admin.js', mockFirebaseAdmin(fake, {
    adminAuth: { verifyIdToken: async (token) => ({ uid: token, email: `${token}@example.com`, email_verified: true }) }
}));

const { default: calendar } = await import('../api/reservations/calendar.js');
const { default: availability } = await import('../api/reservations/availability.js');
const { default: create } = await import('../api/reservations/create.js');
const { __clearCacheForTests, addDays, slotIds } = await import('../api/_lib/reservations.js');

mock.method(console, 'log', () => {});
mock.method(console, 'warn', () => {});
mock.method(console, 'error', () => {});

let seed = 20261226;
function random() {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (min, max) => min + Math.floor(random() * (max - min + 1));
const pick = (list) => list[int(0, list.length - 1)];
const time = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

let ip = 0;
async function call(handler, options) {
    const { req, res } = createFakeReqRes(options);
    // A new visitor each time: the rate limit has its own tests.
    ip += 1;
    req.socket.remoteAddress = `10.${(ip >> 16) & 255}.${(ip >> 8) & 255}.${ip & 255}`;
    await handler(req, res);
    return { status: res.statusCode, body: JSON.parse(res.body) };
}

function scenario() {
    const today = addDays('2026-12-20', int(0, 60));
    const nowMinutes = int(0, 1439);
    // Honduras is UTC-6 all year.
    const now = Date.parse(`${today}T00:00:00Z`) + (nowMinutes + 360) * 60_000;

    const hours = {};
    for (let day = 0; day < 7; day += 1) {
        const open = int(16, 30) * 30;
        hours[day] = random() < 0.15 ? null : [time(open), time(Math.min(1440 - 30, open + int(2, 20) * 30))];
    }
    const config = {
        hours,
        bookingWindowDays: int(2, 10),
        minLeadMinutes: pick([0, 30, 30, 90, 300, 1500]),
        closedDates: random() < 0.4 ? [addDays(today, int(0, 5))] : []
    };

    const rigs = Array.from({ length: int(1, 4) }, (_, i) => ({
        id: random() < 0.3 ? `rig_${i}` : `rig-${i}`, name: `Rig ${i}`, type: i % 2 ? 'premium' : 'standard',
        status: i > 0 && random() < 0.15 ? 'maintenance' : 'active'
    }));

    const bookings = [];
    const locks = [];
    for (let i = int(0, 24); i > 0; i -= 1) {
        const date = addDays(today, int(0, config.bookingWindowDays - 1));
        const start = int(16, 42) * 30;
        const duration = int(1, 3);
        const rig = pick(rigs);
        const ids = slotIds(date, start, start + duration * 60, 30, rig.id);
        if (ids.some((id) => locks.some((lock) => lock.id === id))) continue;
        const status = pick(['pending', 'approved', 'approved', 'cancelled', 'rejected', 'payment_pending', 'deleted']);
        const lapsed = random() < 0.4;
        const id = `r${i}`;
        const expiry = now + (lapsed ? -60_000 : 600_000);
        if (status !== 'deleted') bookings.push({ id, status, date, start, end: start + duration * 60, rig: rig.id, lapsed });
        ids.forEach((lock) => locks.push({ id: lock, reservationId: id, expiresAt: { toMillis: () => expiry } }));
    }

    const lockdowns = Array.from({ length: int(0, 3) }, (_, i) => {
        const start = int(16, 40) * 30;
        const allDay = random() < 0.2;
        return {
            id: `l${i}`, date: addDays(today, int(0, 5)), active: random() > 0.2,
            ...(allDay ? {} : { start: time(start), end: time(Math.min(1439, start + int(1, 8) * 30)) })
        };
    });

    fake.setDocs('settings', [{ id: 'reservations', ...config }]);
    fake.setDocs('rigs', rigs);
    fake.setDocs('reservations', bookings);
    fake.setDocs('reservationLocks', locks);
    fake.setDocs('availabilityLockdowns', lockdowns);
    __clearCacheForTests();
    mock.timers.reset();
    mock.timers.enable({ apis: ['Date'], now });

    return { today, nowMinutes, config, rigs: rigs.filter((rig) => rig.status === 'active'), bookings, lockdowns };
}

/* Free simulators for a slot, or null if it can't be booked at all. */
function expected(s, offset, start, duration) {
    const date = addDays(s.today, offset);
    const open = s.config.closedDates.includes(date) ? null : s.config.hours[weekday(date)];
    const end = start + duration * 60;
    if (!open || start < mins(open[0]) || end > mins(open[1])) return null;
    if (offset * 1440 + start - s.nowMinutes < s.config.minLeadMinutes) return null;
    for (const block of s.lockdowns) {
        if (block.date !== date || !block.active) continue;
        if (!block.start || (start < mins(block.end) && end > mins(block.start))) return null;
    }
    return s.rigs.filter((rig) => {
        for (let minute = start; minute < end; minute += 1) {
            if (s.bookings.some((b) => b.date === date && b.rig === rig.id && minute >= b.start && minute < b.end &&
                (['pending', 'approved'].includes(b.status) || (b.status === 'payment_pending' && !b.lapsed)))) return false;
        }
        return true;
    }).map((rig) => rig.id);
}

test('every hour offered matches a separate calculation, in 300 random situations', async () => {
    let checked = 0;
    for (let round = 0; round < 300; round += 1) {
        const s = scenario();
        const duration = int(1, 8);
        const where = `round ${round}, ${duration} h, now ${s.today} ${time(s.nowMinutes)}`;
        const { status, body } = await call(calendar, { query: { duration: String(duration) } });
        assert.equal(status, 200, where);
        assert.equal(body.days.length, s.config.bookingWindowDays, where);

        for (const [offset, day] of body.days.entries()) {
            const at = `${where}, ${day.date}`;
            assert.equal(day.date, addDays(s.today, offset), at);
            const open = s.config.closedDates.includes(day.date) ? null : s.config.hours[weekday(day.date)];
            assert.equal(day.status === 'closed', !open, at);
            if (!open) continue;

            const offered = new Map(day.hours.map((hour) => [hour.time, hour.available]));
            for (let start = mins(open[0]); start < mins(open[1]); start += 60) {
                const free = expected(s, offset, start, duration);
                assert.equal(offered.get(time(start)) === true, Boolean(free?.length), `${at} ${time(start)}`);
                checked += 1;

                const longest = day.hours.find((hour) => hour.time === time(start))?.maxHours;
                if (longest === undefined) continue;
                for (let hours = 1; hours <= 8; hours += 1) {
                    assert.equal(hours <= longest, Boolean(expected(s, offset, start, hours)?.length), `${at} ${time(start)} up to ${longest} h, tried ${hours}`);
                }
            }
            assert.equal(day.status === 'available', [...offered.values()].includes(true), at);

            // The simulators step has to agree with the calendar.
            const start = mins(open[0]) + 60 * int(0, Math.max(0, Math.ceil((mins(open[1]) - mins(open[0])) / 60) - 1));
            const free = expected(s, offset, start, duration);
            const rigs = await call(availability, { query: { date: day.date, time: time(start), duration: String(duration) } });
            if (free === null) assert.notEqual(rigs.status, 200, `${at} ${time(start)}`);
            else assert.deepEqual(rigs.body.rigs?.filter((rig) => rig.available).map((rig) => rig.id), free, `${at} ${time(start)}`);
        }
    }
    assert.ok(checked > 5000, `only ${checked} hours checked`);
});

test('random bookings never overlap, and one fails only when its slot is taken', async () => {
    let made = 0;
    let refused = 0;
    for (let round = 0; round < 25; round += 1) {
        const s = scenario();
        fake.setDocs('users', []);
        fake.setDocs('promotions', [{ id: 'free', name: 'Gratis', active: true, kind: 'percent', value: 100, code: 'GRATIS' }]);
        for (let i = 0; i < 25; i += 1) {
            const uid = `u${round}-${i}`;
            await fake.doc(`users/${uid}`).set({ name: 'Cliente Prueba', phoneNumber: '+50499990000', email: `${uid}@example.com` });
            const offset = int(0, s.config.bookingWindowDays - 1);
            const date = addDays(s.today, offset);
            const open = s.config.hours[weekday(date)];
            const duration = int(1, 4);
            const start = open ? mins(open[0]) + 60 * int(0, 6) : 840;
            const rigIds = s.rigs.filter(() => random() < 0.5).map((rig) => rig.id);
            if (!rigIds.length) rigIds.push(s.rigs[0].id);

            const free = expected(s, offset, start, duration);
            const { status, body } = await call(create, {
                method: 'POST', headers: { authorization: `Bearer ${uid}` },
                body: { date, time: time(start), duration, rigIds, payment: 'efectivo', promoCode: 'GRATIS', customer: { name: 'Cliente Prueba', phoneNumber: '+50499990000' } }
            });
            const can = Boolean(free) && rigIds.every((id) => free.includes(id));
            assert.equal(status < 300, can, `round ${round}.${i} ${date} ${time(start)} ${duration} h: ${status} ${JSON.stringify(body)}`);
            if (can) {
                made += 1;
                rigIds.forEach((rig) => s.bookings.push({ status: 'pending', date, rig, start, end: start + duration * 60 }));
            } else refused += 1;
        }
    }
    assert.ok(made > 50 && refused > 50, `${made} made, ${refused} refused`);
});

test.after(() => mock.timers.reset());
