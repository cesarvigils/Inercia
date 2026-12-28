/*
 * Demo: en lugar de firebase/firestore. Lo que usa el panel, sobre los datos
 * inventados de este navegador (demo/store.js). Nada sale de acá.
 */
import { Timestamp, newId, onOtherTab, save, state } from '../store.js';

export { Timestamp };

const SERVER_TIME = { __serverTime: true };
const DELETE = { __delete: true };
const listeners = new Set();
const pause = () => new Promise((resolve) => { setTimeout(resolve, 60); });

export const initializeFirestore = () => ({ demo: true });
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const serverTimestamp = () => SERVER_TIME;
export const deleteField = () => DELETE;

export const collection = (_db, name) => ({ name, filters: [] });
export const doc = (first, name, id) => (first.filters ? { name: first.name, id: newId() } : { name, id });
export const where = (field, op, value) => ({ field, op, value });
export const orderBy = (field, direction = 'asc') => ({ order: field, direction });
export const limit = (max) => ({ max });
export const query = (base, ...filters) => ({ name: base.name, filters: [...base.filters, ...filters] });

const table = (name) => (state.data[name] ??= {});
const plain = (value) => (value instanceof Timestamp ? value.toMillis() : value);
const read = (data, path) => path.split('.').reduce((value, key) => value?.[key], data);
const TESTS = {
    '==': (a, b) => a === b,
    '!=': (a, b) => a !== b,
    '<': (a, b) => a < b,
    '<=': (a, b) => a <= b,
    '>': (a, b) => a > b,
    '>=': (a, b) => a >= b,
    in: (a, b) => b.includes(a),
    'array-contains': (a, b) => Array.isArray(a) && a.includes(b)
};

const docSnapshot = (name, id) => {
    const data = table(name)[id];
    return { id, exists: () => data !== undefined, data: () => (data ? { ...data } : undefined) };
};

function run({ name, filters }) {
    let ids = Object.keys(table(name));
    for (const filter of filters) {
        if (filter.op) {
            ids = ids.filter((id) => {
                const value = plain(read(table(name)[id], filter.field));
                return value !== undefined && TESTS[filter.op](value, plain(filter.value));
            });
        }
        if (filter.order) {
            const sign = filter.direction === 'desc' ? -1 : 1;
            const key = (id) => plain(read(table(name)[id], filter.order));
            ids = ids.filter((id) => key(id) !== undefined).sort((a, b) => (key(a) < key(b) ? -sign : key(a) > key(b) ? sign : 0));
        }
        if (filter.max) ids = ids.slice(0, filter.max);
    }
    const docs = ids.map((id) => docSnapshot(name, id));
    return { docs, size: docs.length, empty: !docs.length, forEach: (each) => docs.forEach(each) };
}

const snapshotOf = (ref) => (ref.filters ? run(ref) : docSnapshot(ref.name, ref.id));

export const getDoc = async (ref) => { await pause(); return snapshotOf(ref); };
export const getDocs = async (ref) => { await pause(); return snapshotOf(ref); };

export function onSnapshot(ref, next) {
    const listener = { name: ref.name, call: () => next(snapshotOf(ref)) };
    listeners.add(listener);
    setTimeout(() => listeners.has(listener) && listener.call(), 60);
    return () => listeners.delete(listener);
}

function changed(names) {
    save();
    listeners.forEach((listener) => names.has(listener.name) && setTimeout(() => listeners.has(listener) && listener.call()));
}

onOtherTab(() => listeners.forEach((listener) => listener.call()));

const stamp = (value) => {
    if (value === SERVER_TIME) return Timestamp.now();
    if (Array.isArray(value)) return value.map(stamp);
    if (value && typeof value === 'object' && !(value instanceof Timestamp)) {
        return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([key, v]) => [key, stamp(v)]));
    }
    return value;
};

function write({ op, ref, data }) {
    const docs = table(ref.name);
    if (op === 'delete') delete docs[ref.id];
    else if (op === 'set') docs[ref.id] = stamp(data);
    else {
        if (!docs[ref.id]) throw Object.assign(new Error('not-found'), { code: 'not-found' });
        const copy = structuredCloneWithTimes(docs[ref.id]);
        for (const [path, value] of Object.entries(data)) {
            const keys = path.split('.');
            const last = keys.pop();
            const target = keys.reduce((node, key) => (node[key] = node[key] && typeof node[key] === 'object' ? node[key] : {}), copy);
            if (value === DELETE) delete target[last];
            else target[last] = stamp(value);
        }
        docs[ref.id] = copy;
    }
    if (ref.name === 'botCommands' && op === 'set') answerBot(ref.id);
    if (ref.name === 'acRigs' && ref.id === 'request' && op === 'set') answerRigs(docs[ref.id]);
}

function structuredCloneWithTimes(value) {
    if (Array.isArray(value)) return value.map(structuredCloneWithTimes);
    if (value && typeof value === 'object' && !(value instanceof Timestamp)) {
        return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, structuredCloneWithTimes(v)]));
    }
    return value;
}

/* El bot de mentira contesta en un segundo. */
function answerBot(id) {
    setTimeout(() => {
        const command = table('botCommands')[id];
        if (command?.status !== 'pending') return;
        Object.assign(command, { status: 'done', result: 'Listo (demo: no se mandó nada).', output: 'Demo: acá se ven los registros del bot.' });
        changed(new Set(['botCommands']));
    }, 1000);
}

/* La PC de control de mentira (js/rig-control.js). */
function answerRigs({ id, action, payload }) {
    setTimeout(() => {
        const { status } = table('acRigs');
        delete table('acRigs').request;
        const change = (ids, work) => status.rigs.filter((r) => ids.includes(r.id)).forEach(work);
        const all = status.rigs.map((r) => r.id);
        const off = (r) => { r.online = r.driving = false; };
        const on = (r) => { if (r.wake) r.online = r.steam = true; };
        const details = {};
        let message = 'Listo';
        if (action === 'openShop' || action === 'wake') change(payload.ids || all, on);
        if (action === 'closeShop') {
            change(all.filter((x) => status.rigs.find((r) => r.id === x).online), (r) => { details[r.id] = { ok: true, message: '' }; off(r); });
            message = 'Apagando todos';
        }
        if (action === 'closeGame') change(payload.ids, (r) => { r.driving = false; });
        if (action === 'power' && payload.action === 'shutdown') change(payload.ids, (r) => { details[r.id] = { ok: true, message: '' }; off(r); });
        if (action === 'power' && payload.action === 'cancel') change(payload.ids, on);
        if (action === 'session') {
            for (const { id: rig, name, car } of payload.drivers) {
                change([rig], (r) => {
                    details[rig] = r.steam ? { ok: true, message: '' } : { ok: false, message: 'Steam no abrió; ábrelo e inicia sesión en este simulador' };
                    if (r.steam) Object.assign(r, { driving: true, driver: { name, car } });
                });
            }
            message = `En camino a la pista: ${Object.values(details).filter((d) => d.ok).length} de ${payload.drivers.length}`;
        }
        status.results = [{ id, failed: false, message, details }];
        status.at = Timestamp.now();
        changed(new Set(['acRigs']));
    }, 900);
}

async function commit(writes) {
    await pause();
    writes.forEach(write);
    changed(new Set(writes.map((w) => w.ref.name)));
}

export async function addDoc(base, data) {
    const ref = { name: base.name, id: newId() };
    await commit([{ op: 'set', ref, data }]);
    return ref;
}
export const setDoc = (ref, data, { merge = false } = {}) =>
    commit([{ op: 'set', ref, data: merge ? { ...table(ref.name)[ref.id], ...data } : data }]);
export const updateDoc = (ref, data) => commit([{ op: 'update', ref, data }]);
export const deleteDoc = (ref) => commit([{ op: 'delete', ref }]);

function recorder(writes) {
    return {
        set: (ref, data) => writes.push({ op: 'set', ref, data }),
        update: (ref, data) => writes.push({ op: 'update', ref, data }),
        delete: (ref) => writes.push({ op: 'delete', ref })
    };
}

export function writeBatch() {
    const writes = [];
    return { ...recorder(writes), commit: () => commit(writes) };
}

export async function runTransaction(_db, work) {
    const writes = [];
    const result = await work({ ...recorder(writes), get: async (ref) => snapshotOf(ref) });
    await commit(writes);
    return result;
}
