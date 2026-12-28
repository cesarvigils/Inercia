/*
 * Los datos del demo: inventados (demo/seed.js), solo en este navegador
 * (localStorage). Cada día se arman de nuevo, para que siempre haya reservas
 * "hoy"; lo que se probó ayer se pierde.
 */
import { todayIn } from '../js/format.js';
import { seed } from './seed.js';

export const ACCOUNTS = [
    { uid: 'demo-admin', email: 'admin@inercia.test', password: 'demo1234' },
    { uid: 'demo-worker', email: 'empleado@inercia.test', password: 'demo1234' }
];

export class Timestamp {
    constructor(ms) { this.ms = ms; }
    static fromDate(date) { return new Timestamp(date.getTime()); }
    static fromMillis(ms) { return new Timestamp(ms); }
    static now() { return new Timestamp(Date.now()); }
    get seconds() { return Math.floor(this.ms / 1000); }
    toDate() { return new Date(this.ms); }
    toMillis() { return this.ms; }
    toJSON() { return { __time: this.ms }; }
}

const KEY = 'demo:admin:data:7';
const revive = (_key, value) => (value && typeof value === 'object' && '__time' in value ? new Timestamp(value.__time) : value);

export const newId = () => Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);

function load() {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY), revive);
        if (saved?.day === todayIn()) return saved;
    } catch {
        // Copia dañada o sin storage: se arma de nuevo.
    }
    return { day: todayIn(), data: seed(todayIn(), Timestamp) };
}

export const state = load();

export function save() {
    try {
        localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
        // Sin espacio: dura hasta recargar.
    }
}

/* Panel y kiosco en dos pestañas: lo que guarda una se ve en la otra. */
export function onOtherTab(listener) {
    window.addEventListener('storage', (event) => {
        if (event.key !== KEY || !event.newValue) return;
        state.data = JSON.parse(event.newValue, revive).data;
        listener();
    });
}

export function reset() {
    localStorage.removeItem(KEY);
    localStorage.removeItem('admin:userDirectory');
}
