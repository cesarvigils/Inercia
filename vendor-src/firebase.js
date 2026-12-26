// Entry for public/vendor/firebase.js (npm run build:vendor). Only the
// pieces the page uses, bundled and served from this app so the page can
// run with script-src 'self' and no third-party script at runtime.
export { initializeApp } from 'firebase/app';
export {
    initializeAuth,
    browserLocalPersistence,
    signInWithEmailAndPassword,
    sendPasswordResetEmail,
    signOut,
    onIdTokenChanged
} from 'firebase/auth';
