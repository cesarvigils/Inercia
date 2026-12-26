/*
 * demo/store.js — everything the demo "knows", kept in this browser
 * (localStorage). Nothing here leaves the device. RESET puts it back.
 */

import { addDays, today } from './dates.js';

const KEY = 'inercia-demo-v1';

export const DEMO_EMAIL = 'demo@inercia.test';
export const DEMO_PASSWORD = 'demo1234';
const PROFILE = { name: 'Cliente Demo', email: DEMO_EMAIL, phone: '+504 9999-0000', phoneNumber: '+504 9999-0000', provider: 'password' };

export const RIGS = [
    ...Array.from({ length: 8 }, (_, i) => ({ id: `std-${i + 1}`, name: `Simulador ${i + 1}`, type: 'standard', order: i + 1, sort: i + 1 })),
    ...Array.from({ length: 2 }, (_, i) => ({ id: `pre-${i + 1}`, name: `Premium ${i + 1}`, type: 'premium', order: i + 1, sort: 20 + i }))
];
const rigsById = (...ids) => RIGS.filter((rig) => ids.includes(rig.id)).map(({ id, name, type }) => ({ id, name, type }));

/* Next day from `offset` that isn't Monday (closed). */
function openDay(offset) {
    const date = addDays(today(), offset);
    return new Date(`${date}T12:00:00Z`).getUTCDay() === 1 ? addDays(date, 1) : date;
}

function seed() {
    const customer = { name: PROFILE.name, email: PROFILE.email, phoneNumber: PROFILE.phone };
    const booking = (id, data) => ({
        id, uid: 'demo', customer, code: `IN-DEMO-${id.toUpperCase()}`, createdAt: new Date().toISOString(), ...data
    });
    return {
        accounts: { demo: { uid: 'demo', email: DEMO_EMAIL, password: DEMO_PASSWORD, displayName: PROFILE.name, photoURL: '', provider: 'password' } },
        docs: { 'users/demo': PROFILE },
        current: null,
        reservations: [
            booking('prox1', { date: openDay(2), time: '18:00', duration: 2, rigs: rigsById('std-1', 'std-2'), payment: { method: 'paypal', paidAt: Date.now() }, status: 'approved', pricing: { base: 800, discount: 0, total: 800 } }),
            booking('prox2', { date: openDay(4), time: '16:00', duration: 1, rigs: rigsById('pre-1'), payment: 'transferencia', status: 'pending', pricing: { base: 400, discount: 0, total: 400 } }),
            booking('hist1', { date: openDay(-12), time: '19:00', duration: 1, rigs: rigsById('std-4'), payment: 'transferencia', status: 'approved', pricing: { base: 200, discount: 0, total: 200 } })
        ]
    };
}

function load() {
    try {
        return JSON.parse(localStorage.getItem(KEY)) || seed();
    } catch {
        return seed();
    }
}

export const state = load();

export function save() {
    try {
        localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
        // Private mode: the demo still works until the page is closed.
    }
}

export function reset() {
    Object.keys(localStorage).filter((key) => /^inercia/.test(key)).forEach((key) => localStorage.removeItem(key));
}
