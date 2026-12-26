/*
 * demo stand-in for firebase/auth: accounts live in this browser
 * (demo/store.js). Same function names and error codes as the real one, only
 * for what the site uses.
 */

import { save, state } from '../store.js';

const listeners = new Set();
const fail = (code) => Object.assign(new Error(code), { code });

function userFrom(uid) {
    const account = uid && state.accounts[uid];
    if (!account) return null;
    return {
        uid,
        email: account.email,
        displayName: account.displayName || null,
        photoURL: account.photoURL || null,
        providerData: [{ providerId: account.provider === 'google' ? 'google.com' : 'password' }],
        getIdToken: async () => `demo-${uid}`
    };
}

const auth = {
    app: { name: 'demo' },
    currentUser: userFrom(state.current),
    onAuthStateChanged: (listener) => onAuthStateChanged(auth, listener)
};

function setCurrent(uid) {
    state.current = uid;
    save();
    auth.currentUser = userFrom(uid);
    listeners.forEach((listener) => listener(auth.currentUser));
    return { user: auth.currentUser };
}

export const getAuth = () => auth;
export const browserLocalPersistence = 'local';
export const setPersistence = async () => {};

export function onAuthStateChanged(_auth, listener) {
    listeners.add(listener);
    queueMicrotask(() => listeners.has(listener) && listener(auth.currentUser));
    return () => listeners.delete(listener);
}

const byEmail = (email) => Object.values(state.accounts).find((account) => account.email === email.trim().toLowerCase());

export async function signInWithEmailAndPassword(_auth, email, password) {
    const account = byEmail(email);
    if (!account || account.password !== password) throw fail('auth/invalid-credential');
    return setCurrent(account.uid);
}

export async function createUserWithEmailAndPassword(_auth, email, password) {
    if (byEmail(email)) throw fail('auth/email-already-in-use');
    const uid = `u${Date.now().toString(36)}`;
    state.accounts[uid] = { uid, email: email.trim().toLowerCase(), password, displayName: '', photoURL: '', provider: 'password' };
    return setCurrent(uid);
}

export class GoogleAuthProvider {
    setCustomParameters() {}
}

/* Always the same made-up Google account, with no phone, as the real one. */
export async function signInWithPopup() {
    if (!state.accounts.google) {
        state.accounts.google = { uid: 'google', email: 'google@inercia.test', displayName: 'Cuenta Google Demo', photoURL: '', provider: 'google' };
    }
    return setCurrent('google');
}

export async function updateProfile(user, changes) {
    Object.assign(state.accounts[user.uid], changes);
    Object.assign(user, changes);
    save();
}

export const signOut = async () => { setCurrent(null); };
export const sendPasswordResetEmail = async () => {};
