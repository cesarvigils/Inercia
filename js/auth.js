/*
 * js/auth.js
 *
 * Handles all client-side authentication UI and logic: builds the login/
 * register/forgot-password modal markup and the logged-in profile menu
 * (injectAuthMarkup, called immediately below), then wires up Firebase
 * Auth (email/password, Google sign-in, password reset, sign-out).
 *
 * Firestore side effect: on successful register or Google sign-in, this
 * writes/merges a profile document at Firestore `users/<uid>` (name,
 * email, phone, provider, ...). This is the profile document that
 * api/reservations/create.js and api/_lib/paypal-reservation.js read from
 * later when creating a reservation — reservations always pull the
 * customer's name/email/phone from Firestore, never from client input,
 * so this write path is where those fields originate.
 *
 * No named exports — loaded as a <script type="module"> on every page
 * that needs the login button / profile menu (it injects its own HTML,
 * so the host page just needs an #authBtn / #authPfp element and to load
 * this script).
 *
 * Hardcoded Firebase Storage URLs below (brand logo, default profile
 * picture) point at files in this project's own Storage bucket
 * (inerciaapp-e0cc4) with public download tokens — if those images are
 * replaced in Storage, the token in the URL changes and these URLs need
 * updating too.
 */

import { auth } from '../firebase-config.js';

import { validatePhone } from '../lib/phone.js';
import { enhancePhoneInput } from './phone-input.js';
import { ensureContact } from './complete-profile.js';
import { validateNames } from '../lib/person-name.js';

// For members, SUSCRIBITE in the navbar becomes their tier (GOLD / PLATINO / ZAFIRO).
import './nav-membership.js';

import {
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    signInWithPopup,
    GoogleAuthProvider,
    updateProfile,
    onAuthStateChanged,
    setPersistence,
    browserLocalPersistence,
    signOut,
        sendPasswordResetEmail

} from 'firebase/auth';

// Firestore (users/{uid}) is only needed right after sign-up / Google
// sign-in, so it's loaded then instead of with every page.
const loadDb = () => import('../firebase-db.js');

function injectAuthMarkup() {

    if (!document.getElementById('authModal')) {
        document.body.insertAdjacentHTML('beforeend', `
<div class="auth-modal" id="authModal" aria-hidden="true">
  <div class="auth-modal-backdrop" id="authModalBackdrop"></div>
  <div class="auth-modal-panel" role="dialog" aria-modal="true" aria-labelledby="authModalTitle">
    <button class="auth-modal-close" id="authModalClose" type="button" aria-label="Cerrar">&times;</button>
    <div class="auth-modal-brand">
      <img src="/media/logo.webp" alt="Simuladores Inercia">
    </div>
    <div class="auth-tabs">
      <button class="auth-tab active" type="button" data-auth-tab="login">INICIAR SESIÓN</button>
      <button class="auth-tab" type="button" data-auth-tab="register">REGISTRARSE</button>
    </div>
    <form class="auth-form active" id="loginForm" novalidate>
      <div class="auth-heading">
        <h2 id="authModalTitle">BIENVENIDO</h2>
        <p>Iniciá sesión en tu cuenta de Simuladores Inercia.</p>
      </div>
      <label class="auth-field">
        <span>CORREO ELECTRÓNICO</span>
        <input type="email" id="loginEmail" placeholder="correo@ejemplo.com" autocomplete="email" required>
      </label>
      <label class="auth-field">
        <span>CONTRASEÑA</span>
        <input type="password" id="loginPassword" placeholder="Tu contraseña" autocomplete="current-password" required>
      </label>
<button
    class="auth-forgot"
    id="forgotPasswordBtn"
    type="button"
>
    ¿OLVIDASTE TU CONTRASEÑA?
</button>
      <button class="auth-submit" type="submit">INICIAR SESIÓN</button>
      <div class="auth-divider" data-google><span>O</span></div>
      <button class="google-auth-btn" id="googleLoginBtn" type="button" data-google><svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.4 13.7 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M47 24.6c0-1.6-.2-3.1-.4-4.6H24v9h12.9a11 11 0 0 1-4.8 7.2l7.7 6C44.4 38 47 32 47 24.6z"/><path fill="#FBBC05" d="M10.5 28.6a14.5 14.5 0 0 1 0-9.2l-8-6.2a24 24 0 0 0 0 21.6z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.5-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-8 6.2C6.5 42.6 14.6 48 24 48z"/></svg><span>CONTINUAR CON GOOGLE</span></button>
      <p class="auth-switch">¿No tenés una cuenta? <button type="button" data-switch-auth="register">REGISTRATE</button></p>
    </form>
    <form class="auth-form" id="registerForm">
      <div class="auth-heading">
        <h2>CREAR CUENTA</h2>
        <p>Registrate para acceder a Simuladores Inercia.</p>
      </div>
      <div class="auth-names">
        <label class="auth-field">
          <span>NOMBRE</span>
          <input type="text" id="registerName" placeholder="Tu nombre" autocomplete="given-name" maxlength="40" required>
        </label>
        <label class="auth-field">
          <span>APELLIDO</span>
          <input type="text" id="registerLastName" placeholder="Tu apellido" autocomplete="family-name" maxlength="40" required>
        </label>
      </div>
      <small class="phone-hint names-hint" id="registerNamesHint" role="alert"></small>
      <div class="auth-field">
        <span><label for="registerPhone">NÚMERO DE TELÉFONO</label></span>
        <input type="tel" id="registerPhone" placeholder="9999-9999" autocomplete="tel" required>
      </div>
      <label class="auth-field">
        <span>CORREO ELECTRÓNICO</span>
        <input type="email" id="registerEmail" placeholder="correo@ejemplo.com" autocomplete="email" required>
      </label>
      <label class="auth-field">
        <span>CONTRASEÑA</span>
        <input type="password" id="registerPassword" placeholder="Mínimo 6 caracteres" autocomplete="new-password" minlength="6" required>
      </label>
      <label class="auth-field">
        <span>CONFIRMAR CONTRASEÑA</span>
        <input type="password" id="registerPasswordConfirm" placeholder="Repetí tu contraseña" autocomplete="new-password" minlength="6" required>
      </label>
      <button class="auth-submit" type="submit">CREAR CUENTA</button>
      <div class="auth-divider" data-google><span>O</span></div>
      <button class="google-auth-btn" id="googleRegisterBtn" type="button" data-google><svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.7 1.2 9.2 3.6l6.9-6.9C35.9 2.4 30.5 0 24 0 14.6 0 6.5 5.4 2.6 13.2l8 6.2C12.4 13.7 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M47 24.6c0-1.6-.2-3.1-.4-4.6H24v9h12.9a11 11 0 0 1-4.8 7.2l7.7 6C44.4 38 47 32 47 24.6z"/><path fill="#FBBC05" d="M10.5 28.6a14.5 14.5 0 0 1 0-9.2l-8-6.2a24 24 0 0 0 0 21.6z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.2 1.5-4.9 2.3-8.2 2.3-6.3 0-11.6-4.2-13.5-9.9l-8 6.2C6.5 42.6 14.6 48 24 48z"/></svg><span>REGISTRARSE CON GOOGLE</span></button>
      <p class="auth-switch">¿Ya tenés una cuenta? <button type="button" data-switch-auth="login">INICIÁ SESIÓN</button></p>
    </form>
    <p class="auth-message" id="authMessage"></p>
  </div>
</div>`);
    }
if (!document.getElementById('forgotPasswordModal')) {

    document.body.insertAdjacentHTML(
        'beforeend',
        `
        <div
            class="auth-modal forgot-password-modal"
            id="forgotPasswordModal"
            aria-hidden="true"
        >

            <div
                class="auth-modal-backdrop"
                id="forgotPasswordBackdrop"
            ></div>

            <div
                class="auth-modal-panel"
                role="dialog"
                aria-modal="true"
                aria-labelledby="forgotPasswordTitle"
            >

                <button
                    class="auth-modal-close"
                    id="forgotPasswordClose"
                    type="button"
                    aria-label="Cerrar"
                >
                    &times;
                </button>

                <div class="auth-modal-brand">

                    <img
                        src="/media/logo.webp"
                        alt="Simuladores Inercia"
                    >

                </div>

                <form
                    class="auth-form active"
                    id="forgotPasswordForm"
                >

                    <div class="auth-heading">

                        <h2 id="forgotPasswordTitle">
                            RECUPERAR CONTRASEÑA
                        </h2>

                        <p>
                            Ingresá el correo de tu cuenta y te enviaremos
                            un enlace para restablecer tu contraseña.
                        </p>

                    </div>

                    <label class="auth-field">

                        <span>
                            CORREO ELECTRÓNICO
                        </span>

                        <input
                            type="email"
                            id="forgotPasswordEmail"
                            placeholder="correo@ejemplo.com"
                            autocomplete="email"
                            required
                        >

                    </label>

                    <button
                        class="auth-submit"
                        type="submit"
                    >
                        ENVIAR ENLACE
                    </button>

                    <button
                        class="forgot-back-btn"
                        id="forgotPasswordBack"
                        type="button"
                    >
                        VOLVER A INICIAR SESIÓN
                    </button>

                    <p
                        class="auth-message"
                        id="forgotPasswordMessage"
                    ></p>

                </form>

            </div>

        </div>
        `
    );
}
    if (!document.getElementById('profileMenu')) {
        document.body.insertAdjacentHTML('beforeend', `
<div class="profile-menu" id="profileMenu" role="menu" aria-label="Cuenta" aria-hidden="true">
  <div class="profile-menu-user">
    <img id="profileMenuPfp" src="" alt="">
    <div>
      <strong id="profileMenuName">USUARIO</strong>
      <span id="profileMenuEmail"></span>
    </div>
  </div>
  <button id="profileBtn" class="profile-menu-item" type="button" role="menuitem" tabindex="-1">PERFIL</button>
  <button id="logoutBtn" class="profile-menu-item" type="button" role="menuitem" tabindex="-1">CERRAR SESIÓN</button>
</div>`);
    }

}

injectAuthMarkup();


/* Sign-up phone: country picker + formatting (js/phone-input.js). */

const registerPhoneField =
    enhancePhoneInput(
        document.getElementById('registerPhone')
    );


/* =========================================================
   SHOW / HIDE PASSWORD

   Adds an eye button inside every password field of the auth
   modal so people typing on a phone can check what they typed.
   Passwords go back to hidden whenever the modal closes
   (see closeAuthModal()).
   ========================================================= */

const EYE_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5C6.5 5 2.7 9.4 1.5 12c1.2 2.6 5 7 10.5 7s9.3-4.4 10.5-7C21.3 9.4 17.5 5 12 5Zm0 11.5A4.5 4.5 0 1 1 12 7.5a4.5 4.5 0 0 1 0 9Zm0-2.3a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z"/></svg>';

const EYE_OFF_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3.3 2 2 3.3l3.2 3.2C3.3 7.9 2.1 9.9 1.5 12c1.2 2.6 5 7 10.5 7 1.9 0 3.6-.5 5-1.3l3.7 3.7 1.3-1.3L3.3 2ZM12 16.5A4.5 4.5 0 0 1 7.5 12c0-.8.2-1.5.5-2.1l1.7 1.7a2.2 2.2 0 0 0 2.7 2.7l1.7 1.7c-.6.3-1.3.5-2.1.5Zm0-11.5c5.5 0 9.3 4.4 10.5 7-.6 1.3-1.6 2.8-3 4.1l-3.3-3.3c.2-.5.3-1.1.3-1.8A4.5 4.5 0 0 0 12 7.5c-.6 0-1.2.1-1.8.3L7.9 5.6C9.2 5.2 10.5 5 12 5Z"/></svg>';

function setPasswordVisible(
    input,
    button,
    visible
) {

    input.type =
        visible
            ? 'text'
            : 'password';

    button.innerHTML =
        visible
            ? EYE_OFF_ICON
            : EYE_ICON;

    button.setAttribute(
        'aria-label',
        visible
            ? 'Ocultar contraseña'
            : 'Mostrar contraseña'
    );

    button.setAttribute(
        'aria-pressed',
        String(visible)
    );
}

const passwordToggles = [];

document
    .querySelectorAll('#authModal input[type="password"]')
    .forEach((input) => {

        const wrap =
            document.createElement('span');

        wrap.className =
            'auth-password-wrap';

        input.replaceWith(wrap);
        wrap.appendChild(input);

        const button =
            document.createElement('button');

        button.type =
            'button';

        button.className =
            'auth-password-toggle';

        setPasswordVisible(input, button, false);

        button.addEventListener('click', (event) => {

            // The field lives inside a <label>; don't let the click
            // bounce focus around or trigger anything else.
            event.preventDefault();

            setPasswordVisible(
                input,
                button,
                input.type === 'password'
            );

            input.focus();
        });

        wrap.appendChild(button);

        passwordToggles.push({ input, button });
    });

function hideAllPasswords() {
    passwordToggles.forEach(({ input, button }) => {
        setPasswordVisible(input, button, false);
    });
}


/* =========================================================
   ELEMENTS
   ========================================================= */

const authBtn = document.getElementById('authBtn');
const authPfp = document.getElementById('authPfp');

const authModal = document.getElementById('authModal');
const authModalBackdrop = document.getElementById('authModalBackdrop');
const authModalClose = document.getElementById('authModalClose');

const authTabs = document.querySelectorAll('[data-auth-tab]');
const authSwitchButtons = document.querySelectorAll('[data-switch-auth]');

const loginForm = document.getElementById('loginForm');
const registerForm = document.getElementById('registerForm');
const forgotPasswordBtn =
    document.getElementById(
        'forgotPasswordBtn'
    );

const forgotPasswordModal =
    document.getElementById(
        'forgotPasswordModal'
    );
if (forgotPasswordModal) {
    forgotPasswordModal.inert = true;
}

if (
    authModal &&
    !authModal.classList.contains('open')
) {
    authModal.inert = true;
}

const forgotPasswordBackdrop =
    document.getElementById(
        'forgotPasswordBackdrop'
    );

const forgotPasswordClose =
    document.getElementById(
        'forgotPasswordClose'
    );

const forgotPasswordBack =
    document.getElementById(
        'forgotPasswordBack'
    );

const forgotPasswordForm =
    document.getElementById(
        'forgotPasswordForm'
    );

const forgotPasswordEmail =
    document.getElementById(
        'forgotPasswordEmail'
    );

const forgotPasswordMessage =
    document.getElementById(
        'forgotPasswordMessage'
    );
const googleLoginBtn = document.getElementById('googleLoginBtn');
const googleRegisterBtn = document.getElementById('googleRegisterBtn');

const authMessage = document.getElementById('authMessage');

const profileMenu = document.getElementById('profileMenu');
const profileMenuPfp = document.getElementById('profileMenuPfp');
const profileMenuName = document.getElementById('profileMenuName');
const profileMenuEmail = document.getElementById('profileMenuEmail');

const logoutBtn = document.getElementById('logoutBtn');
const profileBtn = document.getElementById('profileBtn');


const DEFAULT_PFP =
    '/media/default-avatar.webp';

setPersistence(auth, browserLocalPersistence)
    .catch((error) => {
        console.error('Error configurando persistencia:', error);
    });


function openAuthModal() {

    closeProfileMenu();


    if (authModal) {

        authModal.inert =
            false;

        authModal.setAttribute(
            'aria-hidden',
            'false'
        );

        authModal.classList.add(
            'open'
        );
    }


    document.body.classList.add(
        'auth-modal-open'
    );
}


function closeAuthModal() {

    hideAllPasswords();

    if (
        authModal
            ?.contains(
                document.activeElement
            )
    ) {

        document.activeElement
            ?.blur();
    }


    if (authModal) {

        authModal.classList.remove(
            'open'
        );

        authModal.setAttribute(
            'aria-hidden',
            'true'
        );

        authModal.inert =
            true;
    }


    document.body.classList.remove(
        'auth-modal-open'
    );


    hideMessage();
}
function openForgotPasswordModal() {

    hideMessage();

    const loginEmail =
        document
            .getElementById('loginEmail')
            ?.value
            ?.trim();


    if (
        forgotPasswordEmail &&
        loginEmail
    ) {

        forgotPasswordEmail.value =
            loginEmail;
    }


    /*
     * Quitamos foco ANTES de ocultar.
     */

    if (
        document.activeElement instanceof HTMLElement
    ) {

        document.activeElement.blur();
    }


    /*
     * Ocultar login correctamente.
     */

    authModal?.classList.remove(
        'open'
    );

    authModal?.setAttribute(
        'aria-hidden',
        'true'
    );

    if (authModal) {
        authModal.inert = true;
    }


    /*
     * Activar forgot password.
     */

    if (forgotPasswordModal) {

        forgotPasswordModal.inert =
            false;

        forgotPasswordModal.setAttribute(
            'aria-hidden',
            'false'
        );

        forgotPasswordModal.classList.add(
            'open'
        );
    }


    document.body.classList.add(
        'auth-modal-open'
    );


    /*
     * Dar foco DESPUÉS de abrir.
     */

    requestAnimationFrame(
        () => {

            forgotPasswordEmail
                ?.focus();
        }
    );
}


function closeForgotPasswordModal(
    reopenLogin = false
) {

    /*
     * Muy importante:
     * quitamos foco antes de aria-hidden.
     */

    if (
        forgotPasswordModal
            ?.contains(
                document.activeElement
            )
    ) {

        document.activeElement
            ?.blur();
    }


    /*
     * Ocultar recuperación.
     */

    if (forgotPasswordModal) {

        forgotPasswordModal.classList.remove(
            'open'
        );

        forgotPasswordModal.setAttribute(
            'aria-hidden',
            'true'
        );

        forgotPasswordModal.inert =
            true;
    }


    /*
     * Limpiar mensaje.
     */

    if (forgotPasswordMessage) {

        forgotPasswordMessage.textContent =
            '';

        forgotPasswordMessage.classList.remove(
            'show',
            'error',
            'success'
        );
    }


    /*
     * Volver al login.
     */

    if (reopenLogin) {

        if (authModal) {

            authModal.inert =
                false;

            authModal.setAttribute(
                'aria-hidden',
                'false'
            );

            authModal.classList.add(
                'open'
            );
        }


        document.body.classList.add(
            'auth-modal-open'
        );


        requestAnimationFrame(
            () => {

                document
                    .getElementById(
                        'loginEmail'
                    )
                    ?.focus();
            }
        );


    } else {

        document.body.classList.remove(
            'auth-modal-open'
        );
    }
}
/* =========================================================
   PROFILE MENU
   ========================================================= */

function profileMenuItems() {
    return profileMenu
        ? [...profileMenu.querySelectorAll('[role="menuitem"]')]
        : [];
}


function openProfileMenu({ focusFirst = false } = {}) {
    profileMenu?.classList.add('open');
    profileMenu?.setAttribute('aria-hidden', 'false');
    authBtn?.setAttribute('aria-expanded', 'true');

    if (focusFirst) {
        profileMenuItems()[0]?.focus();
    }
}


function closeProfileMenu({ returnFocus = false } = {}) {
    if (!profileMenu?.classList.contains('open')) return;

    profileMenu.classList.remove('open');
    profileMenu.setAttribute('aria-hidden', 'true');
    authBtn?.setAttribute('aria-expanded', 'false');

    if (returnFocus) {
        authBtn?.focus();
    }
}


/*
 * Keyboard support inside the open menu: arrow keys / Home / End move
 * between items, Tab closes it (focus moves on naturally). Escape is
 * handled by the document-level listener below.
 */
profileMenu?.addEventListener('keydown', (event) => {

    const items = profileMenuItems();
    const index = items.indexOf(document.activeElement);

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();

        const step = event.key === 'ArrowDown' ? 1 : -1;

        items[(index + step + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
        event.preventDefault();
        items[0]?.focus();
    } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1]?.focus();
    } else if (event.key === 'Tab') {
        closeProfileMenu();
    }
});


/* =========================================================
   PROFILE BUTTON
   ========================================================= */

authBtn?.addEventListener('click', (event) => {

    event.stopPropagation();

    if (auth.currentUser) {
        // event.detail is 0 for keyboard activation (Enter / Space).
        if (profileMenu?.classList.contains('open')) {
            closeProfileMenu();
        } else {
            openProfileMenu({ focusFirst: event.detail === 0 });
        }
    } else {
        openAuthModal();
    }

});


authModalClose?.addEventListener('click', closeAuthModal);

authModalBackdrop?.addEventListener('click', closeAuthModal);


document.addEventListener('click', (event) => {

    if (
        profileMenu?.classList.contains('open') &&
        !profileMenu.contains(event.target) &&
        !authBtn?.contains(event.target)
    ) {
        closeProfileMenu();
    }

});


document.addEventListener(
    'keydown',
    (
        event
    ) => {

        if (
            event.key !==
            'Escape'
        ) {

            return;
        }


        if (
            forgotPasswordModal
                ?.classList
                .contains(
                    'open'
                )
        ) {

            closeForgotPasswordModal(
                true
            );

            return;
        }
        if (
            authModal
                ?.classList
                .contains(
                    'open'
                )
        ) {
            closeAuthModal();
        }
        closeProfileMenu({
            returnFocus: profileMenu?.contains(document.activeElement)
        });
    }
);


/* =========================================================
   LOGIN / REGISTER TABS
   ========================================================= */

function setAuthTab(tab) {

    authTabs.forEach((button) => {

        button.classList.toggle(
            'active',
            button.dataset.authTab === tab
        );

    });


    loginForm?.classList.toggle(
        'active',
        tab === 'login'
    );


    registerForm?.classList.toggle(
        'active',
        tab === 'register'
    );


    hideMessage();
}


authTabs.forEach((button) => {

    button.addEventListener('click', () => {
        setAuthTab(button.dataset.authTab);
    });

});


authSwitchButtons.forEach((button) => {

    button.addEventListener('click', () => {
        setAuthTab(button.dataset.switchAuth);
    });

});


/* =========================================================
   MESSAGES
   ========================================================= */

function showMessage(message, type = 'error') {

    if (!authMessage) return;

    authMessage.textContent = message;

    authMessage.classList.remove(
        'error',
        'success'
    );

    authMessage.classList.add(
        'show',
        type
    );
}


function hideMessage() {

    if (!authMessage) return;

    authMessage.textContent = '';

    authMessage.classList.remove(
        'show',
        'error',
        'success'
    );
}


function friendlyAuthError(error) {

    switch (error.code) {

        case 'auth/email-already-in-use':
            return 'Ese correo ya está registrado.';

        case 'auth/invalid-email':
            return 'Correo electrónico inválido.';

        case 'auth/weak-password':
            return 'La contraseña es demasiado débil.';

        case 'auth/user-not-found':
        case 'auth/wrong-password':
        case 'auth/invalid-credential':
            return 'Correo o contraseña incorrectos.';

        case 'auth/too-many-requests':
            return 'Demasiados intentos. Intentá más tarde.';

        case 'auth/popup-closed-by-user':
            return 'Se cerró la ventana de Google.';

        case 'auth/popup-blocked':
            return 'El navegador bloqueó la ventana de Google. Permitila e intentá de nuevo.';

        case 'auth/cancelled-popup-request':
            return '';

        case 'auth/operation-not-allowed':
        case 'auth/unauthorized-domain':
            return 'Entrar con Google no está disponible ahora. Usá tu correo y contraseña.';

        case 'auth/account-exists-with-different-credential':
            return 'Ya tenés una cuenta con ese correo. Entrá con tu contraseña.';

        case 'auth/network-request-failed':
            return 'No hay conexión. Revisá tu internet e intentá de nuevo.';

        case 'permission-denied':
            return 'No hay permisos para guardar los datos de la cuenta.';

        default:

            console.error(
                '[AUTH] Error:',
                error
            );

            return 'Ocurrió un error. Intentá de nuevo.';
    }

}




function showForgotMessage(
    text,
    type = 'error'
) {

    if (!forgotPasswordMessage) {
        return;
    }


    forgotPasswordMessage
        .textContent =
        text;


    forgotPasswordMessage
        .classList.remove(
            'error',
            'success'
        );


    forgotPasswordMessage
        .classList.add(
            'show',
            type
        );
}


function friendlyResetError(
    error
) {

    switch (
        error.code
    ) {

        case 'auth/invalid-email':

            return (
                'Ese correo electrónico no es válido.'
            );


        case 'auth/missing-email':

            return (
                'Ingresá tu correo electrónico.'
            );


        case 'auth/too-many-requests':

            return (
                'Demasiados intentos. Intentá de nuevo en unos minutos.'
            );


        case 'auth/network-request-failed':

            return (
                'No pudimos conectar con Firebase. Revisá tu conexión.'
            );


        default:

            console.error(
                '[FORGOT PASSWORD]',
                error
            );


            return (
                'No pudimos procesar la solicitud. Intentá de nuevo.'
            );
    }
}




forgotPasswordBtn
    ?.addEventListener(
        'click',
        () => {

            openForgotPasswordModal();
        }
    );



forgotPasswordClose
    ?.addEventListener(
        'click',
        () => {

            closeForgotPasswordModal(
                true
            );
        }
    );


forgotPasswordBackdrop
    ?.addEventListener(
        'click',
        () => {

            closeForgotPasswordModal(
                true
            );
        }
    );


forgotPasswordBack
    ?.addEventListener(
        'click',
        () => {

            closeForgotPasswordModal(
                true
            );
        }
    );
forgotPasswordForm
    ?.addEventListener(
        'submit',
        async (
            event
        ) => {

            event.preventDefault();


const email =
    forgotPasswordEmail
        ?.value
        ?.trim();


if (!email) {

    showForgotMessage(
        'Ingresá tu correo electrónico.'
    );

    forgotPasswordEmail
        ?.focus();

    return;
}


const validEmail =
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/
        .test(email);


if (!validEmail) {

    showForgotMessage(
        'Ingresá un correo electrónico válido.'
    );

    forgotPasswordEmail
        ?.focus();

    return;
}


            const submitBtn =
                forgotPasswordForm
                    .querySelector(
                        'button[type="submit"]'
                    );


            const originalText =
                submitBtn
                    ?.textContent ||
                'ENVIAR ENLACE';


            if (submitBtn) {

                submitBtn.disabled =
                    true;

                submitBtn.textContent =
                    'ENVIANDO...';
            }


            try {

                await sendPasswordResetEmail(
                    auth,
                    email
                );


                showForgotMessage(
                    'Si existe una cuenta con ese correo, recibirás un enlace para restablecer tu contraseña. Revisá también spam o correo no deseado.',
                    'success'
                );


            } catch (
                error
            ) {

                showForgotMessage(
                    friendlyResetError(
                        error
                    ),
                    'error'
                );


            } finally {

                if (
                    submitBtn
                ) {

                    submitBtn.disabled =
                        false;

                    submitBtn.textContent =
                        originalText;
                }
            }
        }
    );


/* =========================================================
   AUTH STATE
   ========================================================= */

document.addEventListener('inercia:profile-saved', (event) => {
    if (profileMenuName) profileMenuName.textContent = event.detail.name;
});

onAuthStateChanged(auth, (user) => {

    // Google no da el teléfono: si falta, se pide en cualquier página.
    if (user?.providerData.some((item) => item.providerId === 'google.com')) {
        ensureContact(user).catch((error) => console.warn('[AUTH] No se pudo revisar el perfil:', error));
    }

    if (user) {

        const photo =
            user.photoURL ||
            DEFAULT_PFP;


        if (authPfp) {
            authPfp.src = photo;
        }


        if (profileMenuPfp) {
            profileMenuPfp.src = photo;
        }


        if (profileMenuName) {

            profileMenuName.textContent =
                user.displayName ||
                'USUARIO';
        }


        if (profileMenuEmail) {

            profileMenuEmail.textContent =
                user.email ||
                '';
        }


        authBtn?.classList.add(
            'logged-in'
        );

        authBtn?.setAttribute('aria-label', 'Cuenta');
        authBtn?.setAttribute('aria-haspopup', 'menu');
        authBtn?.setAttribute('aria-controls', 'profileMenu');
        authBtn?.setAttribute('aria-expanded', 'false');


    } else {

        if (authPfp) {
            authPfp.src = DEFAULT_PFP;
        }


        if (profileMenuPfp) {
            profileMenuPfp.src = DEFAULT_PFP;
        }


        if (profileMenuName) {
            profileMenuName.textContent = 'USUARIO';
        }


        if (profileMenuEmail) {
            profileMenuEmail.textContent = '';
        }


        authBtn?.classList.remove(
            'logged-in'
        );

        authBtn?.setAttribute('aria-label', 'Iniciar sesión');
        authBtn?.removeAttribute('aria-haspopup');
        authBtn?.removeAttribute('aria-controls');
        authBtn?.removeAttribute('aria-expanded');


        closeProfileMenu();

    }

});


/* =========================================================
   LOGIN
   ========================================================= */

loginForm?.addEventListener('submit', async (event) => {

    event.preventDefault();

    hideMessage();


    const email =
        document
            .getElementById('loginEmail')
            .value
            .trim();


    const password =
        document
            .getElementById('loginPassword')
            .value;


    if (!email || !password) {

        showMessage(
            'Completá todos los campos.'
        );

        return;
    }


    const submitBtn =
        loginForm.querySelector(
            'button[type="submit"]'
        );


    submitBtn?.setAttribute(
        'disabled',
        'true'
    );


    try {

        await setPersistence(
            auth,
            browserLocalPersistence
        );


        await signInWithEmailAndPassword(
            auth,
            email,
            password
        );


        closeAuthModal();

        loginForm.reset();


    } catch (error) {

        console.error(
            '[LOGIN] Error:',
            error
        );


        showMessage(
            friendlyAuthError(error)
        );


    } finally {

        submitBtn?.removeAttribute(
            'disabled'
        );

    }

});


/* =========================================================
   REGISTER
   ========================================================= */

registerForm?.addEventListener('submit', async (event) => {

    event.preventDefault();

    hideMessage();


    /* ---------------------------------------------------------
       READ FORM
       --------------------------------------------------------- */

    const names = validateNames(
        document.getElementById('registerName').value,
        document.getElementById('registerLastName').value
    );

    const name = names.value;


    const email =
        document
            .getElementById('registerEmail')
            .value
            .trim();


    const phone =
        document
            .getElementById('registerPhone')
            .value
            .trim();


    const password =
        document
            .getElementById('registerPassword')
            .value;


    const passwordConfirm =
        document
            .getElementById('registerPasswordConfirm')
            .value;


    /* ---------------------------------------------------------
       VALIDATION
       --------------------------------------------------------- */

    // Al lado de los campos: en el teléfono el mensaje de abajo no se ve.
    document.getElementById('registerNamesHint').textContent = names.error;

    if (!names.ok) {

        document
            .getElementById(
                names.field === 'first'
                    ? 'registerName'
                    : 'registerLastName'
            )
            .focus();

        return;
    }


    if (
        !email ||
        !phone ||
        !password ||
        !passwordConfirm
    ) {

        showMessage(
            'Completá todos los campos.'
        );

        return;
    }


    /*
     * Normalizamos el teléfono aquí (antes de guardarlo en
     * Firestore) para que TODOS los números nuevos queden en el
     * mismo formato ("+504 9999-9999"), sin importar cómo lo haya
     * escrito el usuario (con o sin +504, guiones, espacios, etc.).
     */

    const phoneCheck =
        registerPhoneField
            ? registerPhoneField.validate()
            : validatePhone(phone);

    if (!phoneCheck.ok) {

        registerPhoneField?.showError(
            phoneCheck.error
        );

        showMessage(
            phoneCheck.error
        );

        return;
    }

    const normalizedPhone =
        phoneCheck.value;


    if (password.length < 6) {

        showMessage(
            'La contraseña debe tener al menos 6 caracteres.'
        );

        return;
    }


    if (
        password !==
        passwordConfirm
    ) {

        showMessage(
            'Las contraseñas no coinciden.'
        );

        return;
    }


    /* ---------------------------------------------------------
       BUTTON
       --------------------------------------------------------- */

    const submitBtn =
        registerForm.querySelector(
            'button[type="submit"]'
        );


    const originalButtonText =
        submitBtn?.textContent ||
        'CREAR CUENTA';


    if (submitBtn) {

        submitBtn.disabled = true;

        submitBtn.textContent =
            'CREANDO CUENTA...';
    }


    try {




        await setPersistence(
            auth,
            browserLocalPersistence
        );


        /* -----------------------------------------------------
           CREATE AUTH ACCOUNT
           ----------------------------------------------------- */





        const result =
            await createUserWithEmailAndPassword(
                auth,
                email,
                password
            );









        await updateProfile(
            result.user,
            {
                displayName: name
            }
        );


 


        /* -----------------------------------------------------
           FIRESTORE PROFILE

           IMPORTANTE:
           phone + phoneNumber se guardan ambos.
           ----------------------------------------------------- */



        const { db, doc, setDoc, serverTimestamp } = await loadDb();

        await setDoc(
            doc(
                db,
                'users',
                result.user.uid
            ),
            {
                name: name,

                email: email,

                /*
                 * Campo principal que usaremos
                 * para reservas. Ya normalizado
                 * (formato "+504 9999-9999").
                 */
                phone: normalizedPhone,

                /*
                 * Compatibilidad con código viejo.
                 */
                phoneNumber: normalizedPhone,

                provider: 'password',

                createdAt:
                    serverTimestamp(),

                updatedAt:
                    serverTimestamp()
            },
            {
                /*
                 * No destruimos otros campos si
                 * el documento ya existe.
                 */
                merge: true
            }
        );





        /* -----------------------------------------------------
           SUCCESS
           ----------------------------------------------------- */

        showMessage(
            '¡CUENTA CREADA EXITOSAMENTE!',
            'success'
        );


        registerForm.reset();


        /*
         * Firebase ya deja autenticado al usuario
         * después de createUserWithEmailAndPassword().
         */

        setTimeout(
            () => {

                closeAuthModal();

            },
            1500
        );


    } catch (error) {

        console.error(
            '[REGISTER] Error creando cuenta:',
            error
        );


        showMessage(
            friendlyAuthError(error),
            'error'
        );


    } finally {

        if (submitBtn) {

            submitBtn.disabled = false;

            submitBtn.textContent =
                originalButtonText;
        }

    }

});


/* =========================================================
   GOOGLE AUTH
   ========================================================= */

/*
 * Los datos (nombre y WhatsApp) los pide js/complete-profile.js cuando
 * onAuthStateChanged avisa que hay sesión; acá no se escribe nada, para no
 * pisar el nombre que alguien ya guardó con el de su cuenta de Google.
 * Sin await antes de signInWithPopup: Safari bloquea la ventana si no se abre
 * en el mismo toque (la persistencia ya se configuró al cargar).
 */
async function continueWithGoogle(event) {

    hideMessage();

    const button = event.currentTarget;
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });

    button.disabled = true;

    try {

        await signInWithPopup(auth, provider);
        closeAuthModal();

    } catch (error) {

        console.warn('[GOOGLE AUTH]', error?.code || error);
        const text = friendlyAuthError(error);
        if (text) showMessage(text);

    } finally {

        button.disabled = false;
    }
}


/* =========================================================
   GOOGLE BUTTONS
   ========================================================= */

/*
 * Google no deja iniciar sesión dentro del navegador de Instagram o
 * Facebook: ahí el botón solo daría error.
 */
if (/Instagram|FBAN|FBAV/.test(navigator.userAgent)) {
    document.querySelectorAll('#authModal [data-google]').forEach((node) => { node.hidden = true; });
}

googleLoginBtn?.addEventListener('click', continueWithGoogle);
googleRegisterBtn?.addEventListener('click', continueWithGoogle);


/* =========================================================
   PERFIL
   The profile overlay (js/profile/profile-view.js) is loaded on first
   use, so pages that never open it don't download it.
   ========================================================= */

let profileView = null;

function loadProfileView() {
    profileView = profileView || import('./profile/profile-view.js');
    return profileView;
}

profileBtn?.addEventListener('click', async () => {

    closeProfileMenu();

    if (!auth.currentUser) return;

    try {
        const view = await loadProfileView();
        view.openProfile(auth.currentUser);
    } catch (error) {
        console.error('Error abriendo el perfil:', error);
    }
});

/*
 * MI CUENTA Y MIS RESERVAS (menú del teléfono, js/menu.js): con sesión
 * abre el perfil en MIS RESERVAS; sin sesión, el login.
 */
document.addEventListener('inercia:open-account', async (event) => {
    if (!auth.currentUser) {
        openAuthModal();
        return;
    }

    try {
        const view = await loadProfileView();
        view.openProfile(auth.currentUser);
        if (event.detail?.section === 'reservations') {
            setTimeout(() => {
                document.getElementById('pfReservations')?.scrollIntoView({ block: 'start' });
            }, 50);
        }
    } catch (error) {
        console.error('Error abriendo el perfil:', error);
    }
});

// Signing out (here or in another tab) closes an open profile.
onAuthStateChanged(auth, (user) => {
    if (!user && profileView) {
        profileView.then((view) => view.closeProfile());
    }
});


/* =========================================================
   LOGOUT
   ========================================================= */

logoutBtn?.addEventListener('click', async () => {

    logoutBtn.disabled = true;


    try {

        await signOut(auth);

        closeProfileMenu();


    } catch (error) {

        console.error(
            'Error cerrando sesión:',
            error
        );


    } finally {

        logoutBtn.disabled = false;

    }

});