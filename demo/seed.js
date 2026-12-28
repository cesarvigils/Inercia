/*
 * Seis meses de un local inventado: clientes, reservas, ventas y gastos.
 * Siempre los mismos para el mismo día. Ningún nombre ni teléfono es real.
 */
import { PLAN_ID } from '../js/pc-logic.js';
import { SHEET_PCS, SHEET_PLAN } from '../js/pc-sheet.js';
import { addDays } from '../js/calendar-logic.js';
import { weekdayOf } from '../js/format.js';
import { slotIds } from '../js/reservation-logic.js';

const NAMES = ['Ana Prueba', 'Luis Ejemplo', 'María Demo', 'Carlos Ficticio', 'Sofía Muestra', 'Diego Inventado', 'Valeria Modelo', 'Josué Simulado', 'Camila Ensayo', 'Andrés Boceto', 'Paola Borrador', 'Kevin Plantilla', 'Lucía Molde', 'Marco Maqueta', 'Elena Croquis', 'Óscar Bosquejo'];
const PRODUCTS = [['Pepsi', 30], ['Agua', 20], ['Red Bull', 60], ['Doritos', 35], ['Guantes', 450]];
const FIXED = [
    ['Alquiler del local', 'renta', 18000, 1, 'transferencia'],
    ['Internet', 'servicios', 1850, 5, 'transferencia'],
    ['Energía eléctrica', 'servicios', 6200, 15, 'transferencia'],
    ['Sueldo empleado', 'sueldos', 13000, 28, 'transferencia']
];
const LOOSE = [
    ['Pepsi y agua (caja)', 'producto', 780, 'efectivo', 'Distribuidora de prueba'],
    ['Snacks', 'producto', 540, 'efectivo', 'Supermercado de prueba'],
    ['Productos de limpieza', 'limpieza', 320, 'efectivo', ''],
    ['Anuncio de Instagram', 'publicidad', 900, 'tarjeta', 'Meta'],
    ['Pedal Fanatec de repuesto', 'equipo', 3400, 'tarjeta', 'Fanatec'],
    ['Cables y adaptadores', 'equipo', 460, 'efectivo', '']
];

export function seed(today, Timestamp) {
    let n = 20261;
    const random = () => { n = (n * 16807) % 2147483647; return n / 2147483647; };
    const pick = (list) => list[Math.floor(random() * list.length)];
    // Hora de Honduras (UTC-6).
    const at = (date, time = '15:00') => {
        const [y, m, d] = date.split('-').map(Number);
        const [h, min] = time.split(':').map(Number);
        return Timestamp.fromMillis(Math.min(Date.UTC(y, m - 1, d, h + 6, min), Date.now() - 60000));
    };

    const rigs = {};
    for (let i = 1; i <= 7; i += 1) rigs[`std-${i}`] = { name: `Simulador ${i}`, type: 'standard', number: i, order: i, status: i === 6 ? 'maintenance' : 'active' };
    for (let i = 1; i <= 3; i += 1) rigs[`pre-${i}`] = { name: `Premium ${i}`, type: 'premium', number: i, order: 10 + i, status: 'active' };

    const users = {};
    NAMES.forEach((name, i) => {
        const created = at(addDays(today, -170 + i * 9));
        users[`cliente-${i}`] = { name, email: `cliente${i + 1}@inercia.test`, phoneNumber: `+504 0000-00${String(i + 10)}`, provider: 'password', createdAt: created, updatedAt: created };
    });

    const reservations = {};
    const locks = {};
    let count = 0;
    const book = (date, time, duration, rigIds, status, method, extra = {}) => {
        count += 1;
        const id = `reserva-${count}`;
        const i = Math.floor(random() * NAMES.length);
        const full = rigIds.reduce((sum, rig) => sum + (rigs[rig].type === 'premium' ? 400 : 200) * duration, 0);
        const total = weekdayOf(date) === 2 ? full / 2 : full;
        const booked = at(addDays(date < today ? date : today, -Math.floor(random() * 2)), '13:00');
        const approved = status === 'approved';
        reservations[id] = {
            uid: `cliente-${i}`,
            code: `IN-DEMO-${String(count).padStart(4, '0')}`,
            customer: { name: NAMES[i], email: `cliente${i + 1}@inercia.test`, phone: `+504 0000-00${String(i + 10)}` },
            date, time, duration, status,
            rigs: rigIds.map((rig) => ({ id: rig, name: rigs[rig].name, type: rigs[rig].type, number: rigs[rig].number })),
            pricing: { subtotal: full, discount: full - total, total, tuesdayPromotionApplied: total !== full },
            payment: { method, ...(method === 'paypal' && { status: 'paid', paypalCaptureId: `DEMO${count}`, totalHNL: total, amountUSD: (total / 26).toFixed(2), exchangeRate: 26 }) },
            confirmation: { status, approvedAt: approved ? booked : null, approvedByEmail: approved && method !== 'paypal' ? 'admin@inercia.test' : null },
            createdAt: booked, updatedAt: booked,
            ...(method === 'transferencia' && { paymentProof: { path: `demo/${id}.svg`, contentType: 'image/svg+xml' } }),
            ...extra
        };
        if (approved && method === 'efectivo' && date < today) {
            reservations[id].paid = { at: at(date, time), by: 'demo-admin', byEmail: 'admin@inercia.test', amount: total, method: 'efectivo' };
        }
        return id;
    };

    const usable = Object.keys(rigs).filter((id) => rigs[id].status === 'active');
    for (let day = -180; day <= 12; day += 1) {
        const date = addDays(today, day);
        const weekday = weekdayOf(date);
        if (weekday === 1 && day !== 0) continue;
        const busy = [0, 5, 6].includes(weekday) ? 5 : weekday === 2 ? 4 : 2;
        const used = new Set();
        const amount = day === 0 ? 6 : day > 0 ? Math.ceil(busy / 2) : busy + Math.floor(random() * 2);
        for (let i = 0; i < amount; i += 1) {
            const hour = 14 + Math.floor(random() * 6);
            const duration = random() < 0.3 ? 2 : 1;
            const wanted = random() < 0.35 ? 2 : 1;
            const free = usable.filter((rig) => !used.has(`${rig}-${hour}`) && !used.has(`${rig}-${hour + 1}`));
            const chosen = Array.from({ length: wanted }, () => free.splice(Math.floor(random() * free.length), 1)[0]).filter(Boolean);
            if (!chosen.length) continue;
            chosen.forEach((rig) => { for (let h = hour; h < hour + duration; h += 1) used.add(`${rig}-${h}`); });
            const waiting = day >= 0 && i < (day === 0 ? 2 : day < 4 ? 1 : 0);
            const method = pick(['efectivo', 'transferencia', 'paypal', 'efectivo']);
            const id = book(date, `${hour}:00`, duration, chosen,
                waiting ? 'pending' : day < 0 && random() < 0.06 ? 'cancelled' : 'approved',
                waiting ? (i ? 'transferencia' : 'efectivo') : method);
            const r = reservations[id];
            if (day < 0 && r.status === 'approved' && r.payment.method === 'efectivo' && random() < 0.06) { r.noShow = true; delete r.paid; }
            if (day >= 0 && r.status !== 'cancelled') {
                for (const rig of chosen) for (const lock of slotIds(date, hour * 60, (hour + duration) * 60, rig)) {
                    locks[lock] = { reservationId: id, createdBy: 'demo', expiresAt: Timestamp.fromMillis(Date.now() + 30 * 86400000), createdAt: r.createdAt };
                }
            }
        }
    }

    // Las que están en pista ahora: demo/boot.js les pone la hora y el simulador.
    ['paypal', 'transferencia', 'paypal'].forEach((method, i) => {
        const id = book(today, '14:00', 1, [i === 1 ? 'pre-2' : 'std-2'], 'approved', method);
        reservations[`en-pista-${i + 1}`] = reservations[id];
        delete reservations[id];
    });

    const products = Object.fromEntries(PRODUCTS.map(([name, price], i) => [`producto-${i}`, { name, price, active: true, createdAt: at(addDays(today, -170)) }]));
    const by = { createdBy: 'demo-admin', createdByEmail: 'admin@inercia.test' };
    const sales = {};
    const expenses = {};
    for (let day = -180; day <= 0; day += 1) {
        const date = addDays(today, day);
        if (weekdayOf(date) === 1 && day !== 0) continue;
        for (let i = 0; i < 1 + Math.floor(random() * 3); i += 1) {
            const p = Math.floor(random() * (random() < 0.1 ? 5 : 4));
            const quantity = 1 + Math.floor(random() * 3);
            sales[`venta-${day + 180}-${i}`] = { type: 'manual', productId: `producto-${p}`, description: PRODUCTS[p][0], quantity, unitPrice: PRODUCTS[p][1], total: PRODUCTS[p][1] * quantity, paymentMethod: pick(['efectivo', 'efectivo', 'tarjeta']), ...by, createdAt: at(date, `${15 + i}:20`) };
        }
        if (random() < 0.24 || day === 0) {
            const [description, category, amount, paymentMethod, supplier] = day === 0 ? LOOSE[1] : pick(LOOSE);
            expenses[`gasto-${day + 180}`] = { date, description, category, amount: Math.round((amount * (0.8 + random() * 0.4)) / 5) * 5, paymentMethod, fromCash: paymentMethod === 'efectivo', supplier, note: '', fixedId: null, ...by, createdAt: at(date, '16:00') };
        }
    }

    const fixedExpenses = {};
    FIXED.forEach(([name, category, amount, day, paymentMethod], i) => {
        const id = `fijo-${i}`;
        fixedExpenses[id] = { name, category, amount, day, paymentMethod, ...by, createdAt: at(addDays(today, -180)) };
        for (let back = 0; back < 6; back += 1) {
            const [y, m] = today.split('-').map(Number);
            const month = new Date(Date.UTC(y, m - 1 - back, day)).toISOString().slice(0, 10);
            // Este mes queda uno sin pagar, para ver el aviso.
            if (month > today || (back === 0 && i === 1)) continue;
            const amountPaid = category === 'servicios' ? Math.round(amount * (0.9 + random() * 0.2)) : amount;
            expenses[`gasto-fijo-${i}-${back}`] = { date: month, description: name, category, amount: amountPaid, paymentMethod, fromCash: false, supplier: '', note: '', fixedId: id, ...by, createdAt: at(month, '10:00') };
        }
    });

    const next = Object.entries(reservations).filter(([, r]) => r.date > today && r.status === 'approved');
    const changeRequests = {};
    [['reschedule', 'No puedo ese día, ¿se puede más tarde?'], ['cancel', 'Nos salió un viaje.']].forEach(([type, note], i) => {
        const [id, r] = next[i + 1] || [];
        if (!r) return;
        changeRequests[`solicitud-${i}`] = { status: 'pending', type, reservationId: id, reservationCode: r.code, customer: r.customer, uid: r.uid, current: { date: r.date, time: r.time, duration: r.duration }, requested: type === 'reschedule' ? { date: addDays(r.date, 1), time: '19:00' } : null, note, createdAt: at(today, '09:00') };
        r.changeRequest = { status: 'pending', id: `solicitud-${i}` };
    });

    const inventory = {};
    [
        ['Volante G29', 'equipo', 7, 0, 'Simuladores Standard'], ['Volante Fanatec', 'equipo', 3, 0, 'Simuladores Premium'],
        ['Audífonos', 'equipo', 10, 0, 'Área de simuladores'], ['Monitor', 'equipo', 13, 0, 'Área de simuladores'],
        ['Pedal de repuesto', 'repuestos', 1, 1, 'Bodega'], ['Cable HDMI', 'repuestos', 6, 2, 'Bodega'], ['Cable USB', 'repuestos', 9, 3, 'Bodega'],
        ['Toallas de papel', 'limpieza', 2, 3, 'Baño'], ['Desinfectante', 'limpieza', 5, 2, 'Bodega'],
        ['Rollo de impresora', 'otros', 8, 3, 'Caja'],
        ...PRODUCTS.map(([name], i) => [name, 'venta', [34, 41, 5, 18, 4][i], [12, 12, 6, 8, 1][i], i < 3 ? 'Refrigeradora' : 'Mostrador', `producto-${i}`])
    ].forEach(([name, area, quantity, minimum, place, productId = null], i) => {
        const moves = [['conteo', 2, 3, ''], ['uso', -1, 1, '']].slice(0, area === 'equipo' ? 1 : 2);
        inventory[`articulo-${i}`] = {
            name, area, quantity, minimum, place, productId, ...by, createdAt: at(addDays(today, -60)),
            recent: moves.reverse().map(([reason, change, ago, note], k) => ({ reason, change, after: quantity + k, note, by: 'admin@inercia.test', at: at(addDays(today, -ago)).toDate().toISOString() }))
        };
    });

    // Las PCs y el plan de mejoras del Sheets.
    SHEET_PCS.forEach(({ id, ...pc }) => {
        inventory[id] = { kind: 'pc', quantity: 1, ...pc, recent: [{ what: 'Cargada del Sheets', by: 'admin@inercia.test', at: at(today).toDate().toISOString() }], ...by, createdAt: at(today) };
    });
    inventory[PLAN_ID] = { kind: 'plan', quantity: 0, name: 'Plan de mejoras', ...SHEET_PLAN, ...by, createdAt: at(today) };

    // Tres devoluciones ya registradas.
    ['efectivo', 'transferencia', 'paypal'].forEach((method, i) => {
        const id = Object.keys(reservations).reverse().find((key) => {
            const r = reservations[key];
            return r.date < today && r.payment.method === method && !r.payment.refunds && (r.status === 'cancelled' || r.paid || method === 'transferencia');
        });
        if (!id) return;
        const r = reservations[id];
        const date = addDays(today, -1 - i);
        const amount = i === 2 ? r.pricing.total : r.pricing.total / 2;
        Object.assign(r.payment, {
            refundedHNL: amount,
            refunds: [{ id: `devuelto-${i}`, method: i === 2 ? undefined : method, date, status: 'COMPLETED', amountHNL: amount, createdAt: at(date).toDate().toISOString(), byEmail: 'admin@inercia.test' }],
            ...(i === 0 && { cashRefundDays: [date] }), ...(i === 2 && { status: 'refunded' })
        });
    });

    // Contadores ya terminados de las reservas de hoy que pasaron.
    const sessions = {};
    Object.entries(reservations)
        .filter(([id, r]) => r.date === today && r.status === 'approved' && !id.startsWith('en-pista'))
        .forEach(([id, r], i) => {
            const [y, m, d] = today.split('-').map(Number);
            const start = Date.UTC(y, m - 1, d, Number(r.time.slice(0, 2)) + 6, 3 + i * 2);
            const end = start + (r.duration * 60 + 4 - i * 3) * 60000;
            if (end > Date.now()) return;
            sessions[`uso-de-${id}`] = { rigs: r.rigs.map(({ id: rig, name, type }) => ({ id: rig, name, type })), date: today, startedAt: Timestamp.fromMillis(start), endedAt: Timestamp.fromMillis(end), minutes: r.duration * 60, customerName: r.customer.name, reservationId: id, reservationCode: r.code, walkIn: false, startedBy: 'demo-admin', startedByEmail: 'admin@inercia.test' };
        });

    const adminLog = {};
    Object.entries(reservations)
        .filter(([, r]) => r.confirmation.approvedByEmail && r.date <= today)
        .slice(-14)
        .forEach(([id, r], i) => {
            adminLog[`log-${i}`] = { action: 'approve', adminUid: 'demo-admin', adminEmail: 'admin@inercia.test', targetType: 'reservation', targetId: id, targetLabel: `${r.code} · ${r.customer.name}`, details: '', at: r.confirmation.approvedAt };
        });

    // CONTROL DE LOS PCS: la PC de control y la del servidor, de mentira.
    const pcs = Array.from({ length: 10 }, (_, i) => ({ id: `pc-${i + 1}`, name: `SIM-${String(i + 1).padStart(2, '0')}`, online: i < 8, driving: i < 2, steam: i !== 5, wake: i !== 9, error: '' }));
    pcs[0].driver = { name: 'Valeria Modelo', car: 'bmw_m3_e30' };
    pcs[1].driver = { name: 'Diego Inventado', car: 'ks_mazda_mx5_cup' };
    const month = today.slice(0, 7);
    const lap = (name, ms) => ({ month, track: 'monza', car: 'bmw_m3_e30', name, ms, at: Timestamp.now() });
    const challenge = { track: 'monza', car: 'bmw_m3_e30', trackName: 'Monza', carName: 'BMW M3 E30', by: 'demo-admin', at: Timestamp.now() };

    // ACCESOS: el equipo y tres clientes con tarjeta.
    const photo = (skin, shirt) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#3a3a3a"/><circle cx="50" cy="40" r="19" fill="${skin}"/><path d="M12 100c0-26 17-36 38-36s38 10 38 36z" fill="${shirt}"/></svg>`)}`;
    const linkedAt = at(addDays(today, -40));
    const person = (kind, name, cardCode, extra = {}) => ({ kind, name, cardCode, photo: '', pinSet: false, createdAt: linkedAt, ...extra });
    const accessPeople = {
        'demo-admin': person('staff', 'Rebeca Prueba', '0012345601', { pinSet: true, photo: photo('#d9a066', '#ff8b00') }),
        'demo-worker': person('staff', 'Tomás Ejemplo', '0012345602'),
        'cliente-0': person('client', NAMES[0], '0012345611', { photo: photo('#8d5524', '#5aa9e6') }),
        'cliente-3': person('client', NAMES[3], '0012345612'),
        'cliente-5': person('client', NAMES[5], null)
    };
    const accessCards = Object.fromEntries(Object.entries(accessPeople).filter(([, p]) => p.cardCode).map(([uid, p]) => [p.cardCode, { uid, status: 'active', linkedAt }]));
    accessCards['0012345613'] = { uid: 'cliente-5', status: 'blocked', linkedAt, blockedAt: at(addDays(today, -4)) };
    const shift = (uid, day, from, to) => ({ uid, name: accessPeople[uid].name, inAt: at(addDays(today, day), from), outAt: to ? at(addDays(today, day), to) : null, inSource: 'card', outSource: to ? 'card' : null, corrections: [] });
    const accessShifts = {
        't-1': shift('demo-admin', -1, '13:40', '21:20'), 't-2': shift('demo-worker', -1, '13:52', null),
        't-3': shift('demo-admin', -2, '13:35', '21:12'), 't-4': shift('demo-worker', -2, '13:58', '21:05')
    };
    const visit = (i, day, time) => ({ uid: `cliente-${i}`, name: NAMES[i], at: at(addDays(today, day), time), source: 'card', reservationId: null });
    const accessVisits = { 'e-1': visit(0, -1, '15:48'), 'e-2': visit(3, -1, '17:02'), 'e-3': visit(0, -5, '14:10') };
    const until = (days) => new Date(at(today).toMillis() + days * 86400000).toISOString();

    return {
        accessPeople, accessCards, accessShifts, accessVisits, accessAlerts: {}, accessPins: { 'demo-admin': { pin: '4826' } },
        coinBalances: { 'cliente-0': { uid: 'cliente-0', balance: 340 }, 'cliente-3': { uid: 'cliente-3', balance: 60 } },
        acRigs: { status: { at: Timestamp.now(), build: 0, rigs: pcs, results: [] } },
        acLan: {
            status: {
                at: Timestamp.now(), addresses: ['192.168.1.12'], running: ['noche'],
                library: {
                    cars: { bmw_m3_e30: {}, ks_mazda_mx5_cup: {}, ks_porsche_911_gt3_r_2016: {} }, tracks: ['monza', 'spa', 'ks_nurburgring/layout_gp_a'],
                    names: { cars: { bmw_m3_e30: 'BMW M3 E30', ks_mazda_mx5_cup: 'Mazda MX5 Cup', ks_porsche_911_gt3_r_2016: 'Porsche 911 GT3 R 2016' }, tracks: { monza: 'Monza', spa: 'Spa', 'ks_nurburgring/layout_gp_a': 'Nürburgring - GP' } }
                },
                servers: [{ id: 'noche', name: 'Carrera de la noche', clients: 10, track: 'monza', port: 9600, http: 8081, entries: [{ model: 'bmw_m3_e30' }, { model: 'ks_mazda_mx5_cup' }] }]
            }
        },
        lapChallenges: { [month]: challenge },
        lapTimes: { 'v-1': lap('Camila Ensayo', 118204), 'v-2': lap('Diego Inventado', 117032), 'v-3': lap('Valeria Modelo', 116450) },
        adminUsers: { 'demo-admin': { enabled: true, role: 'admin', email: 'admin@inercia.test' }, 'demo-worker': { enabled: true, role: 'worker', email: 'empleado@inercia.test' } },
        settings: {
            reservations: { prices: { standard: 200, premium: 400 }, hours: { 1: ['14:00', '21:00'] } },
            botConfig: {},
            coins: { enabled: true },
            botStatus: { lastSeen: Timestamp.now(), whatsappState: 'connected', whatsapp: 'connected', version: 'demo', startedAt: at(addDays(today, -3)) }
        },
        rigs, users, reservations, reservationLocks: locks, products, sales, expenses, fixedExpenses, changeRequests,
        promotions: { 'jueves-40': { name: 'Jueves 40%', kind: 'percent', value: 40, daysOfWeek: [4], active: true, createdAt: at(addDays(today, -60)) } },
        availabilityLockdowns: { 'evento': { date: addDays(today, 6), start: '14:00', end: '17:00', reason: 'Evento privado', active: true, createdAt: at(today) } },
        memberships: {
            'cliente-0': { uid: 'cliente-0', source: 'manual', tier: 'Gold', status: 'ACTIVE', paidThrough: until(75) },
            'cliente-3': { uid: 'cliente-3', source: 'manual', tier: 'Platino', status: 'ACTIVE', paidThrough: until(-12) }
        }, sessions, rigUse: {}, inventory, adminLog, botCommands: {}
    };
}
