/*
 * lib/person-name.js
 *
 * Nombre y apellido, con las mismas reglas en el navegador (js/auth.js y
 * js/complete-profile.js al registrarse, js/reservas.js al reservar) y en el
 * servidor (api/reservations/create.js y api/_lib/paypal-reservation.js).
 * El nombre se guarda junto ("Ana María López") en users/{uid}.name.
 *
 * No puede saber si un apellido es verdadero: solo que lo escribieron y que
 * parece uno.
 *
 * validateNames(first, last) -> { ok, value, field: 'first' | 'last' | '', error }
 * hasFullName(name)          -> true si ya trae nombre y apellido
 * splitName(name)            -> { first, last } para rellenar los dos campos
 */

export const NAME_MAX = 80;

const LETTERS = /^\p{L}[\p{L}\p{M}'’.-]*$/u;
const PARTICLES = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'e', 'da', 'do', 'dos', 'di', 'van', 'von', 'san', 'santa']);
const FILLERS = new Set(['apellido', 'apellidos', 'nombre', 'nombres', 'ninguno', 'ninguna', 'nada', 'test', 'prueba', 'asd', 'asdf', 'qwerty', 'anonimo', 'usuario', 'cliente', 'user', 'null', 'undefined', 'sin', 'no']);

export const cleanName = (value) => String(value ?? '').normalize('NFC').trim().replace(/\s+/g, ' ');
const plain = (word) => word.toLowerCase().normalize('NFD').replace(/[^a-z\p{L}]/gu, '');

/* Una palabra que puede ser nombre o apellido: "Paz" sí; "P.", "de", "xx" no. */
function counts(word) {
    const letters = plain(word);
    return letters.length >= 2 && !PARTICLES.has(letters) && new Set(letters).size > 1;
}

function problem(text, what) {
    if (!text) return `Escribí tu ${what}.`;
    const words = text.split(' ');
    if (!words.every((word) => LETTERS.test(word))) return `Tu ${what} solo puede llevar letras.`;
    if (words.some((word) => FILLERS.has(plain(word))) || !words.some(counts)) return `Escribí tu ${what} completo.`;
    return '';
}

export function validateNames(first, last) {
    const one = cleanName(first);
    const two = cleanName(last);
    const fail = (field, error) => ({ ok: false, value: '', field, error });

    const firstError = problem(one, 'nombre');
    if (firstError) return fail('first', firstError);
    const lastError = problem(two, 'apellido');
    if (lastError) return fail('last', lastError);
    if (plain(one) === plain(two)) return fail('last', 'Pusiste lo mismo en nombre y apellido.');

    const value = `${one} ${two}`;
    if (value.length > NAME_MAX) return fail('last', `Tu nombre completo puede tener hasta ${NAME_MAX} letras.`);
    return { ok: true, value, field: '', error: '' };
}

/*
 * Para cuentas que ya existen: dos palabras distintas que cuenten. No revisa
 * lo demás, para no trabar a quien ya tiene su nombre completo.
 */
export const hasFullName = (name) => new Set(cleanName(name).split(' ').filter(counts).map(plain)).size >= 2;

export function splitName(name) {
    const words = cleanName(name).split(' ').filter(Boolean);
    const cut = words.length > 3 ? 2 : 1;
    return { first: words.slice(0, cut).join(' '), last: words.slice(cut).join(' ') };
}
