/* Demo: en lugar de firebase/auth. Dos cuentas inventadas (demo/store.js). */
import { ACCOUNTS } from '../store.js';

const KEY = 'demo:admin:user';
const listeners = new Set();

const userFrom = (uid) => {
    const account = ACCOUNTS.find((a) => a.uid === uid);
    return account ? { uid, email: account.email, getIdToken: async () => 'demo' } : null;
};

const auth = { app: { name: 'demo' }, currentUser: userFrom(sessionStorage.getItem(KEY)) };

function setCurrent(uid) {
    if (uid) sessionStorage.setItem(KEY, uid);
    else sessionStorage.removeItem(KEY);
    auth.currentUser = userFrom(uid);
    listeners.forEach((listener) => listener(auth.currentUser));
    return { user: auth.currentUser };
}

export const initializeAuth = () => auth;
export const getAuth = () => auth;
export const browserLocalPersistence = 'local';
export const indexedDBLocalPersistence = 'indexedDB';

export function onAuthStateChanged(_auth, listener) {
    listeners.add(listener);
    queueMicrotask(() => listener(auth.currentUser));
    return () => listeners.delete(listener);
}

export async function signInWithEmailAndPassword(_auth, email, password) {
    const account = ACCOUNTS.find((a) => a.email === email.trim().toLowerCase() && a.password === password);
    if (!account) throw Object.assign(new Error('auth/invalid-credential'), { code: 'auth/invalid-credential' });
    return setCurrent(account.uid);
}

export const signOut = async () => { setCurrent(null); };
