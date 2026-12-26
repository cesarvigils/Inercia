/* demo stand-in for firebase/firestore: one document at a time. */
import { save, state } from '../store.js';

export const getFirestore = () => ({});
export const doc = (_db, ...path) => ({ path: path.join('/') });
export const serverTimestamp = () => new Date().toISOString();

export async function getDoc(ref) {
    const data = state.docs[ref.path];
    return { id: ref.path.split('/').pop(), exists: () => Boolean(data), data: () => (data ? { ...data } : undefined) };
}

export async function setDoc(ref, data, { merge = false } = {}) {
    state.docs[ref.path] = { ...(merge && state.docs[ref.path]), ...data };
    save();
}
