#!/usr/bin/env node
/*
 * scripts/marketing-stats.mjs
 *
 * Read-only marketing report from Firestore. It never writes anything and
 * prints only aggregates: no names, phones or emails leave this script.
 *
 * Usage:
 *   FIREBASE_PROJECT_ID=... FIREBASE_CLIENT_EMAIL=... FIREBASE_PRIVATE_KEY=... \
 *     node scripts/marketing-stats.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--out report.json]
 *   node scripts/marketing-stats.mjs --sample data.json   # same report from a JSON dump
 *
 * A service account with only the "Cloud Datastore Viewer" role is enough.
 *
 * Collections read: reservations, sales, users, memberships, rigs,
 * promotions, paypalFailures.
 */

import { readFileSync, writeFileSync } from 'node:fs';

const DAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const LIVE = new Set(['approved']);
const LOST = new Set(['cancelled', 'rejected', 'expired', 'reversed']);

/* ---------------- args ---------------- */

function arg(name) {
    const i = process.argv.indexOf(`--${name}`);
    return i > -1 ? process.argv[i + 1] : null;
}

/* ---------------- helpers ---------------- */

const round = (n) => Math.round(n * 100) / 100;
const pct = (a, b) => (b ? round((a / b) * 100) : null);
const inc = (obj, key, by = 1) => {
    obj[key] = (obj[key] || 0) + by;
};

function toDate(v) {
    if (!v) return null;
    if (typeof v.toDate === 'function') return v.toDate();
    if (typeof v === 'object' && '_seconds' in v) return new Date(v._seconds * 1000);
    if (typeof v === 'object' && 'seconds' in v) return new Date(v.seconds * 1000);
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
}

// Honduras is UTC-6 all year (no DST).
function hnDay(d) {
    return new Date(d.getTime() - 6 * 3600 * 1000).toISOString().slice(0, 10);
}

function weekday(dateStr) {
    return new Date(`${dateStr}T12:00:00Z`).getUTCDay();
}

function customerKey(r) {
    if (r.uid) return `u:${r.uid}`;
    const phone = String(r.customer?.phoneNumber || r.phone || '').replace(/\D/g, '');
    if (phone) return `p:${phone}`;
    const email = String(r.customer?.email || '').trim().toLowerCase();
    return email ? `e:${email}` : null;
}

function total(r) {
    const t = Number(r.pricing?.total ?? r.total ?? 0);
    return Number.isFinite(t) ? t : 0;
}

function rigTypes(r) {
    return (r.rigs || []).map((rig) => String(rig.type || 'desconocido').toLowerCase());
}

/* ---------------- report ---------------- */

export function analyze(data, { from = null, to = null } = {}) {
    const inRange = (d) => d && (!from || d >= from) && (!to || d <= to);
    const all = data.reservations.filter((r) => inRange(r.date));
    const live = all.filter((r) => LIVE.has(r.status));

    /* Funnel / status */
    const byStatus = {};
    for (const r of all) inc(byStatus, r.status || 'sin estado');

    /* Monthly bookings, revenue, rig-hours */
    const monthly = {};
    for (const r of live) {
        const m = r.date.slice(0, 7);
        monthly[m] ||= { reservas: 0, ingresos: 0, horasSimulador: 0, clientesNuevos: 0, clientesRecurrentes: 0 };
        monthly[m].reservas += 1;
        monthly[m].ingresos += total(r);
        monthly[m].horasSimulador += Number(r.duration || 1) * Math.max(1, (r.rigs || []).length);
    }

    /* Customers: new vs returning, frequency, concentration */
    const firstMonth = {};
    const perCustomer = {};
    const sorted = [...live].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    // First visit is judged on all approved history, not just the range,
    // so a regular is not counted as "new" when the range starts late.
    for (const r of data.reservations.filter((x) => LIVE.has(x.status)).sort((a, b) => a.date.localeCompare(b.date))) {
        const k = customerKey(r);
        if (k && !firstMonth[k]) firstMonth[k] = r.date.slice(0, 7);
    }
    const seenInMonth = new Set();
    for (const r of sorted) {
        const k = customerKey(r);
        if (!k) continue;
        perCustomer[k] ||= { visitas: 0, gasto: 0 };
        perCustomer[k].visitas += 1;
        perCustomer[k].gasto += total(r);
        const m = r.date.slice(0, 7);
        const tag = `${m}|${k}`;
        if (seenInMonth.has(tag)) continue;
        seenInMonth.add(tag);
        if (firstMonth[k] === m) monthly[m].clientesNuevos += 1;
        else monthly[m].clientesRecurrentes += 1;
    }
    const customers = Object.values(perCustomer);
    const visitsHist = {};
    for (const c of customers) inc(visitsHist, c.visitas >= 5 ? '5+' : String(c.visitas));
    const spend = customers.map((c) => c.gasto).sort((a, b) => b - a);
    const revenue = spend.reduce((s, x) => s + x, 0);
    const top10n = Math.max(1, Math.ceil(spend.length * 0.1));
    const top10 = spend.slice(0, top10n).reduce((s, x) => s + x, 0);

    /* When: weekday x start hour, in rig-hours */
    const heat = {};
    const byWeekday = {};
    for (const r of live) {
        const wd = DAYS[weekday(r.date)];
        const rigs = Math.max(1, (r.rigs || []).length);
        const start = Number(String(r.time || '0').slice(0, 2));
        for (let h = 0; h < Number(r.duration || 1); h++) {
            heat[wd] ||= {};
            inc(heat[wd], String((start + h) % 24).padStart(2, '0'), rigs);
        }
        byWeekday[wd] ||= { reservas: 0, ingresos: 0 };
        byWeekday[wd].reservas += 1;
        byWeekday[wd].ingresos += total(r);
    }

    /* Rig type mix */
    const rigMix = {};
    for (const r of live) {
        for (const t of rigTypes(r)) {
            rigMix[t] ||= { horasSimulador: 0 };
            rigMix[t].horasSimulador += Number(r.duration || 1);
        }
    }

    /* Deals: Tuesday, promos, membership */
    const deals = {};
    for (const r of live) {
        const d = r.pricing?.appliedDeal;
        const key = d ? (d.kind === 'promo' ? `promo: ${d.name || d.promoId}${d.code ? ` (${d.code})` : ''}` : d.kind) : 'sin descuento';
        deals[key] ||= { reservas: 0, ingresos: 0, descuentoDado: 0, clientesNuevos: 0 };
        deals[key].reservas += 1;
        deals[key].ingresos += total(r);
        deals[key].descuentoDado += Number(d?.savings || r.pricing?.discount || 0);
        const k = customerKey(r);
        if (k && firstMonth[k] === r.date.slice(0, 7) && sorted.find((x) => customerKey(x) === k) === r) {
            deals[key].clientesNuevos += 1;
        }
    }

    /* Payment methods */
    const payments = {};
    for (const r of live) inc(payments, r.payment || r.paymentMethod || 'desconocido');

    /* Lead time: days booked ahead */
    const lead = { 'mismo día': 0, '1 día': 0, '2-3 días': 0, '4-7 días': 0, '8+ días': 0 };
    for (const r of live) {
        const c = toDate(r.createdAt);
        if (!c) continue;
        const days = Math.round((new Date(`${r.date}T12:00:00Z`) - new Date(`${hnDay(c)}T12:00:00Z`)) / 86400000);
        if (days <= 0) lead['mismo día'] += 1;
        else if (days === 1) lead['1 día'] += 1;
        else if (days <= 3) lead['2-3 días'] += 1;
        else if (days <= 7) lead['4-7 días'] += 1;
        else lead['8+ días'] += 1;
    }

    /* Walk-in / manual sales */
    const sales = (data.sales || []).filter((s) => inRange(toDate(s.createdAt) && hnDay(toDate(s.createdAt))));
    const salesMonthly = {};
    const products = {};
    for (const s of sales) {
        const m = hnDay(toDate(s.createdAt)).slice(0, 7);
        salesMonthly[m] ||= { ventas: 0, ingresos: 0 };
        salesMonthly[m].ventas += 1;
        salesMonthly[m].ingresos += Number(s.total || 0);
        if (s.type === 'manual') inc(products, s.description || s.productId || 'sin descripción', Number(s.total || 0));
    }

    /* Sign-ups and sign-up -> first booking */
    const users = data.users || [];
    const signups = {};
    for (const u of users) {
        const d = toDate(u.createdAt);
        if (d && inRange(hnDay(d))) inc(signups, hnDay(d).slice(0, 7));
    }
    const bookedUids = new Set(data.reservations.filter((r) => LIVE.has(r.status) && r.uid).map((r) => r.uid));
    const usersInRange = users.filter((u) => {
        const d = toDate(u.createdAt);
        return d && inRange(hnDay(d));
    });
    const converted = usersInRange.filter((u) => bookedUids.has(u.id)).length;

    /* Memberships */
    const memberships = {};
    for (const m of data.memberships || []) inc(memberships, `${m.source || 'paypal'}:${m.status || 'NONE'}`);

    /* Rigs (capacity) */
    const rigs = {};
    for (const r of data.rigs || []) if (r.active !== false) inc(rigs, String(r.type || 'desconocido').toLowerCase());

    for (const m of Object.values(monthly)) m.ingresos = round(m.ingresos);
    for (const d of Object.values(deals)) {
        d.ingresos = round(d.ingresos);
        d.descuentoDado = round(d.descuentoDado);
    }

    return {
        periodo: { desde: from || all.map((r) => r.date).sort()[0] || null, hasta: to || all.map((r) => r.date).sort().at(-1) || null },
        resumen: {
            reservasCreadas: all.length,
            reservasAprobadas: live.length,
            tasaPerdidas: pct(all.filter((r) => LOST.has(r.status)).length, all.length),
            ingresosReservas: round(live.reduce((s, r) => s + total(r), 0)),
            ticketPromedio: live.length ? round(live.reduce((s, r) => s + total(r), 0) / live.length) : null,
            clientesUnicos: customers.length,
            clientesQueVolvieron: customers.filter((c) => c.visitas > 1).length,
            tasaRetorno: pct(customers.filter((c) => c.visitas > 1).length, customers.length),
            ingresosTop10PctClientes: pct(top10, revenue),
            ventasManuales: sales.length,
            ingresosVentasManuales: round(sales.reduce((s, x) => s + Number(x.total || 0), 0)),
            registros: usersInRange.length,
            registrosQueReservaron: converted,
            conversionRegistroAReserva: pct(converted, usersInRange.length),
            fallosPaypal: (data.paypalFailures || []).length
        },
        estados: byStatus,
        porMes: monthly,
        visitasPorCliente: visitsHist,
        porDia: byWeekday,
        horasSimuladorPorDiaYHora: heat,
        tipoSimulador: rigMix,
        simuladoresActivos: rigs,
        descuentos: deals,
        metodosPago: payments,
        anticipacion: lead,
        ventasManualesPorMes: salesMonthly,
        topProductosManuales: Object.fromEntries(
            Object.entries(products).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => [k, round(v)])
        ),
        registrosPorMes: signups,
        membresias: memberships,
        promocionesActivas: (data.promotions || []).filter((p) => p.active).map((p) => p.name || p.id)
    };
}

/* ---------------- load ---------------- */

async function loadFirestore() {
    const { initializeApp, cert } = await import('firebase-admin/app');
    const { getFirestore } = await import('firebase-admin/firestore');
    const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n').replace(/^"(.*)"$/s, '$1');
    if (!process.env.FIREBASE_PROJECT_ID || !process.env.FIREBASE_CLIENT_EMAIL || !privateKey) {
        throw new Error('Set FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY (or use --sample).');
    }
    initializeApp({
        credential: cert({ projectId: process.env.FIREBASE_PROJECT_ID, clientEmail: process.env.FIREBASE_CLIENT_EMAIL, privateKey })
    });
    const db = getFirestore();
    const read = async (name) => {
        try {
            const snap = await db.collection(name).get();
            return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        } catch (err) {
            console.error(`[aviso] no se pudo leer ${name}: ${err.message}`);
            return [];
        }
    };
    const names = ['reservations', 'sales', 'users', 'memberships', 'rigs', 'promotions', 'paypalFailures'];
    const out = {};
    for (const n of names) out[n] = await read(n);
    return out;
}

/* ---------------- main ---------------- */

if (import.meta.url === `file://${process.argv[1]}`) {
    const sample = arg('sample');
    const data = sample ? JSON.parse(readFileSync(sample, 'utf8')) : await loadFirestore();
    data.reservations = (data.reservations || []).filter((r) => typeof r.date === 'string');
    const report = analyze(data, { from: arg('from'), to: arg('to') });
    const json = JSON.stringify(report, null, 2);
    const out = arg('out');
    if (out) writeFileSync(out, json);
    console.log(json);
}
