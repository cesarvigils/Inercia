/*
 * Lista de cuentas registradas (users/{uid}), compartida por USUARIOS y por
 * el buscador de cliente de NUEVA RESERVA.
 *
 * Leer `users` entero cuesta una lectura por cuenta, y crece con cada
 * cliente nuevo. Ahora se lee entera una sola vez; después solo se piden
 * las cuentas creadas o editadas desde la última vez (updatedAt, que el
 * sitio pone en cada escritura de users/{uid}). La copia queda en este
 * navegador (localStorage) y se borra al cerrar sesión. ACTUALIZAR en
 * USUARIOS vuelve a leer todo.
 *
 * Las membresías (memberships/{uid}) son pocas: se leen una vez por sesión.
 */

import { mergeUsers, matchUsers } from './user-directory-logic.js';

const CACHE_KEY = 'admin:userDirectory';
// Margen por relojes desfasados entre el sitio y este navegador.
const OVERLAP_MS = 10 * 60 * 1000;

let users = null;
let loading = null;
// uid -> documento de memberships (null = no tiene). Completo cuando
// membershipsLoaded; antes solo tiene los que se leyeron uno por uno.
const knownMemberships = new Map();
let membershipsLoaded = false;
let membershipsLoading = null;

const toMillis = (v) => (typeof v?.toMillis === 'function' ? v.toMillis() : typeof v === 'number' ? v : 0);

function readCache() {
    try {
        const raw = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
        return raw && Array.isArray(raw.users) && raw.syncedAt ? raw : null;
    } catch {
        return null;
    }
}

function writeCache(list, syncedAt) {
    try {
        localStorage.setItem(CACHE_KEY, JSON.stringify({ syncedAt, users: list }));
    } catch {
        /* sin espacio: la próxima vez se lee entera */
    }
}

// Lo que se guarda de cada cuenta: lo justo para listar y buscar.
const slim = (id, data) => ({
    id,
    name: data.name || '',
    email: data.email || '',
    phone: data.phoneNumber || data.phone || '',
    createdAt: toMillis(data.createdAt) || null,
    updatedAt: toMillis(data.updatedAt) || null
});

/*
 * deps: el objeto `fs` de js/panel.js. force = true relee todo.
 * Devuelve [{ id, name, email, phone, createdAt, updatedAt }].
 */
export function loadUserDirectory(deps, { force = false } = {}) {
    if (users && !force) return Promise.resolve(users);
    if (loading) return loading;
    const { db, collection, query, where, getDocs, Timestamp } = deps;
    const started = Date.now();
    const cached = force ? null : readCache();

    loading = (async () => {
        let list;
        if (cached) {
            const since = Timestamp.fromMillis(cached.syncedAt - OVERLAP_MS);
            const snap = await getDocs(query(collection(db, 'users'), where('updatedAt', '>', since)));
            list = mergeUsers(cached.users, snap.docs.map((d) => slim(d.id, d.data())));
        } else {
            const snap = await getDocs(collection(db, 'users'));
            list = snap.docs.map((d) => slim(d.id, d.data()));
        }
        users = list;
        writeCache(list, started);
        return list;
    })().finally(() => {
        loading = null;
    });
    return loading;
}

/* memberships/{uid} de todos: Map uid -> documento, o null si las reglas no dejan. */
export function loadMembershipDocs(deps, { force = false } = {}) {
    if (membershipsLoaded && !force) return Promise.resolve(knownMemberships);
    if (membershipsLoading) return membershipsLoading;
    const { db, collection, getDocs } = deps;
    membershipsLoading = getDocs(collection(db, 'memberships'))
        .then((snap) => {
            knownMemberships.clear();
            snap.docs.forEach((d) => knownMemberships.set(d.id, d.data()));
            membershipsLoaded = true;
            return knownMemberships;
        })
        .catch((error) => {
            console.warn('[USUARIOS] Membresías:', error?.code || error);
            return null;
        })
        .finally(() => {
            membershipsLoading = null;
        });
    return membershipsLoading;
}

/* El documento de membresía si ya se sabe (null = no tiene); undefined si no se leyó. */
export function cachedMembership(uid) {
    if (knownMemberships.has(uid)) return knownMemberships.get(uid);
    return membershipsLoaded ? null : undefined;
}

export function rememberMembership(uid, data) {
    knownMemberships.set(uid, data ?? null);
}

export const searchUsers = (text, options) => matchUsers(users || [], text, options);

/* Al cerrar sesión: nada de datos de clientes queda en el navegador. */
export function forgetUserDirectory() {
    users = null;
    knownMemberships.clear();
    membershipsLoaded = false;
    try {
        localStorage.removeItem(CACHE_KEY);
    } catch {
        /* nada */
    }
}
