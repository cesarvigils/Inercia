/*
 * Partes puras de js/user-directory.js (se prueban en Node):
 * unir la copia guardada con lo que cambió, y buscar cuentas.
 */

/* Lo nuevo reemplaza a lo guardado con el mismo id. */
export function mergeUsers(saved = [], changed = []) {
    const byId = new Map(saved.map((u) => [u.id, u]));
    for (const user of changed) byId.set(user.id, user);
    return [...byId.values()];
}

const fold = (v) =>
    String(v ?? '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

/*
 * Cuentas que coinciden con el texto por nombre, correo o teléfono (en el
 * teléfono solo cuentan los dígitos). Primero las que empiezan igual.
 */
export function matchUsers(users, text, { limit = 6 } = {}) {
    const needle = fold(text).trim();
    if (needle.length < 2) return [];
    const digits = needle.replace(/\D/g, '');
    const scored = [];
    for (const user of users) {
        const name = fold(user.name);
        const email = fold(user.email);
        const phone = String(user.phone || '').replace(/\D/g, '');
        let score = 0;
        if (name.startsWith(needle) || email.startsWith(needle)) score = 3;
        else if (name.split(/\s+/).some((part) => part.startsWith(needle))) score = 2;
        else if (name.includes(needle) || email.includes(needle)) score = 1;
        else if (digits.length >= 4 && phone.includes(digits)) score = 1;
        if (score) scored.push([score, user]);
    }
    return scored
        .sort((a, b) => b[0] - a[0] || String(a[1].name).localeCompare(String(b[1].name)))
        .slice(0, limit)
        .map(([, user]) => user);
}
