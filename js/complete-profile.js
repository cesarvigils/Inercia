/*
 * js/complete-profile.js
 *
 * COMPLETÁ TUS DATOS: Google gives us an email and maybe a name, never a
 * phone. Without a full name and WhatsApp the server can't take a booking and the
 * bot can't write to them, so this asks for both right after signing in. The
 * only ways out are saving or signing out.
 *
 * ensureContact(user) checks users/{uid} and opens the modal if something is
 * missing. js/auth.js calls it for Google accounts on every page (the check
 * is remembered per account, so it costs one read), and js/reservas.js for
 * any account without a surname or phone that tries to book.
 */

import { signOut, updateProfile } from 'firebase/auth';
import { auth } from '../firebase-config.js';
import { hasFullName, splitName, validateNames } from '../lib/person-name.js';
import { validatePhone } from '../lib/phone.js';
import { enhancePhoneInput } from './phone-input.js';

// contactOk2: desde que se pide el apellido, las cuentas ya revisadas se revisan otra vez.
const okKey = (uid) => `inercia:contactOk2:${uid}`;

function remembered(uid) {
    try {
        return localStorage.getItem(okKey(uid)) === '1';
    } catch {
        return false;
    }
}

function remember(uid) {
    try {
        localStorage.setItem(okKey(uid), '1');
    } catch {
        // Private mode: it's just checked again on the next page.
    }
}

let pending = null;

/* Resolves true when the account has a full name and a phone, false otherwise. */
export function ensureContact(user, { force = false } = {}) {
    if (!user) return Promise.resolve(false);
    if (!force && remembered(user.uid)) return Promise.resolve(true);
    pending = pending || check(user).finally(() => { pending = null; });
    return pending;
}

async function check(user) {
    const store = await import('../firebase-db.js');
    const ref = store.doc(store.db, 'users', user.uid);
    const snapshot = await store.getDoc(ref);
    const saved = snapshot.exists() ? snapshot.data() : null;
    const name = String(saved?.name || '').trim();
    const phone = String(saved?.phone || saved?.phoneNumber || '').trim();

    if (hasFullName(name) && validatePhone(phone).ok) {
        remember(user.uid);
        return true;
    }

    return ask(user, { name: name || user.displayName || '', phone, isNew: !saved, ref, store });
}

function ask(user, { name, phone, isNew, ref, store }) {
    return new Promise((resolve) => {
        const lastFocus = document.activeElement;
        const modal = document.createElement('div');
        modal.className = 'auth-modal';
        modal.id = 'completeProfileModal';
        modal.innerHTML = `
            <div class="auth-modal-backdrop"></div>
            <div class="auth-modal-panel" role="dialog" aria-modal="true" aria-labelledby="completeTitle" aria-describedby="completeText">
                <div class="auth-modal-brand"><img src="/media/logo.webp" alt="Simuladores Inercia"></div>
                <form class="auth-form active" novalidate>
                    <div class="auth-heading">
                        <h2 id="completeTitle">COMPLETÁ TUS DATOS</h2>
                        <p id="completeText">Los usamos para tus reservas: la confirmación te llega por WhatsApp.</p>
                    </div>
                    <div class="auth-names">
                        <label class="auth-field">
                            <span>NOMBRE</span>
                            <input type="text" id="completeName" autocomplete="given-name" maxlength="40" required>
                        </label>
                        <label class="auth-field">
                            <span>APELLIDO</span>
                            <input type="text" id="completeLastName" autocomplete="family-name" maxlength="40" required>
                        </label>
                    </div>
                    <div class="auth-field">
                        <span><label for="completePhone">WHATSAPP</label></span>
                        <input type="tel" id="completePhone" autocomplete="tel" required>
                    </div>
                    <button class="auth-submit" type="submit">GUARDAR Y SEGUIR</button>
                    <p class="auth-switch"><button type="button" data-sign-out>CERRAR SESIÓN</button></p>
                </form>
                <p class="auth-message" role="alert"></p>
            </div>`;
        document.body.append(modal);

        const form = modal.querySelector('form');
        const nameInput = modal.querySelector('#completeName');
        const lastInput = modal.querySelector('#completeLastName');
        const phoneInput = modal.querySelector('#completePhone');
        const submit = modal.querySelector('.auth-submit');
        const message = modal.querySelector('.auth-message');
        const known = splitName(name);
        nameInput.value = known.first;
        lastInput.value = known.last;
        const field = enhancePhoneInput(phoneInput, { initial: phone });

        const say = (text) => {
            message.textContent = text;
            message.className = `auth-message${text ? ' show error' : ''}`;
        };

        const close = (done) => {
            modal.remove();
            document.body.classList.remove('auth-modal-open');
            stopWatching();
            lastFocus?.focus?.();
            resolve(done);
        };

        // Signed out from another tab: nothing left to ask.
        const stopWatching = auth.onAuthStateChanged((current) => {
            if (!current) queueMicrotask(() => modal.isConnected && close(false));
        });

        // Keeps Tab inside; there is no Escape on purpose.
        modal.addEventListener('keydown', (event) => {
            if (event.key !== 'Tab') return;
            const items = [...modal.querySelectorAll('input, select, button')].filter((item) => !item.disabled);
            const edge = event.shiftKey ? items[0] : items.at(-1);
            if (document.activeElement !== edge) return;
            event.preventDefault();
            (event.shiftKey ? items.at(-1) : items[0]).focus();
        });

        modal.querySelector('[data-sign-out]').addEventListener('click', () => signOut(auth));

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            say('');
            const names = validateNames(nameInput.value, lastInput.value);
            if (!names.ok) {
                say(names.error);
                (names.field === 'first' ? nameInput : lastInput).focus();
                return;
            }
            const newName = names.value;
            const result = field.validate();
            if (!result.ok) {
                field.showError(result.error);
                phoneInput.focus();
                return;
            }

            submit.disabled = true;
            submit.textContent = 'GUARDANDO…';
            try {
                const google = user.providerData?.some((item) => item.providerId === 'google.com');
                await store.setDoc(ref, {
                    name: newName,
                    phone: result.value,
                    phoneNumber: result.value,
                    email: user.email || '',
                    ...(isNew && {
                        provider: google ? 'google' : 'password',
                        photoURL: user.photoURL || '',
                        createdAt: store.serverTimestamp()
                    }),
                    updatedAt: store.serverTimestamp()
                }, { merge: true });
                if (user.displayName !== newName) {
                    await updateProfile(user, { displayName: newName }).catch(() => {});
                }
                remember(user.uid);
                document.dispatchEvent(new CustomEvent('inercia:profile-saved', { detail: { name: newName } }));
                close(true);
            } catch (error) {
                console.error('[PERFIL] No se pudieron guardar los datos:', error);
                say('No pudimos guardar tus datos. Revisá tu conexión y probá de nuevo.');
                submit.disabled = false;
                submit.textContent = 'GUARDAR Y SEGUIR';
            }
        });

        requestAnimationFrame(() => {
            document.body.classList.add('auth-modal-open');
            modal.classList.add('open');
            ([nameInput, lastInput].find((input) => !input.value) || phoneInput).focus();
        });
    });
}
