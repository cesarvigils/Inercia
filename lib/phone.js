/*
 * lib/phone.js
 *
 * Shared, dependency-free phone number rules used on both sides: the
 * browser (js/auth.js at sign-up, js/reservas.js reads it,
 * js/phone-input.js for the country picker) and the server
 * (api/reservations/create.js, api/_lib/paypal-reservation.js), plus the
 * one-off backfill script (scripts/normalize-phones.mjs). One module,
 * imported everywhere, so a number is never stored or checked two
 * different ways.
 *
 * The bot texts this number, so it has to carry its country code. Honduras is the default: a bare 8-digit number is a
 * Honduran one. Any other country needs its code, either picked in the
 * form's country list or typed with a "+" ("+1 305 555 1234",
 * "+39 333 123 4567"). "00" in front works like "+".
 *
 * validatePhone(raw, iso) -> { ok, value, country, error }
 *                            value is the canonical form ("+504 9999-9999",
 *                            "+1 305 555 1234", "+39 333 123 4567").
 * normalizePhone(raw)     -> canonical form when valid; otherwise a
 *                            best-effort "+<digits>" (never drops what the
 *                            customer typed, so old records still show).
 * formatNational(iso, digits) -> grouping while typing ("9999-9999").
 */

export const DEFAULT_COUNTRY = 'HN';

/*
 * iso, Spanish name, dial code, allowed national lengths (digits after
 * the code), grouping for display, and whether a leading 0 (trunk prefix,
 * as in UK "07700 900123") is dropped after the code.
 */
export const COUNTRIES = [
    { iso: 'HN', name: 'Honduras', dial: '504', lengths: [8], groups: [4, 4], sep: '-' },
    { iso: 'GT', name: 'Guatemala', dial: '502', lengths: [8], groups: [4, 4] },
    { iso: 'SV', name: 'El Salvador', dial: '503', lengths: [8], groups: [4, 4] },
    { iso: 'NI', name: 'Nicaragua', dial: '505', lengths: [8], groups: [4, 4] },
    { iso: 'CR', name: 'Costa Rica', dial: '506', lengths: [8], groups: [4, 4] },
    { iso: 'PA', name: 'Panamá', dial: '507', lengths: [7, 8], groups: [4, 4] },
    { iso: 'BZ', name: 'Belice', dial: '501', lengths: [7], groups: [3, 4] },
    { iso: 'US', name: 'Estados Unidos / Canadá', dial: '1', lengths: [10], groups: [3, 3, 4] },
    { iso: 'MX', name: 'México', dial: '52', lengths: [10, 11], groups: [3, 3, 4] },
    { iso: 'CU', name: 'Cuba', dial: '53', lengths: [8], groups: [4, 4] },
    { iso: 'CO', name: 'Colombia', dial: '57', lengths: [10], groups: [3, 3, 4] },
    { iso: 'VE', name: 'Venezuela', dial: '58', lengths: [10], groups: [3, 3, 4], trunk: true },
    { iso: 'EC', name: 'Ecuador', dial: '593', lengths: [8, 9], groups: [2, 3, 4], trunk: true },
    { iso: 'PE', name: 'Perú', dial: '51', lengths: [8, 9], groups: [3, 3, 3] },
    { iso: 'BO', name: 'Bolivia', dial: '591', lengths: [8], groups: [4, 4] },
    { iso: 'CL', name: 'Chile', dial: '56', lengths: [9], groups: [1, 4, 4] },
    { iso: 'AR', name: 'Argentina', dial: '54', lengths: [10, 11], groups: [3, 3, 4], trunk: true },
    { iso: 'UY', name: 'Uruguay', dial: '598', lengths: [8], groups: [4, 4], trunk: true },
    { iso: 'PY', name: 'Paraguay', dial: '595', lengths: [9], groups: [3, 3, 3], trunk: true },
    { iso: 'BR', name: 'Brasil', dial: '55', lengths: [10, 11], groups: [2, 5, 4] },
    { iso: 'ES', name: 'España', dial: '34', lengths: [9], groups: [3, 3, 3] },
    { iso: 'IT', name: 'Italia', dial: '39', lengths: [9, 10], groups: [3, 3, 4] },
    { iso: 'FR', name: 'Francia', dial: '33', lengths: [9], groups: [1, 2, 2, 2, 2], trunk: true },
    { iso: 'DE', name: 'Alemania', dial: '49', lengths: [10, 11, 12], groups: [3, 4, 5], trunk: true },
    { iso: 'GB', name: 'Reino Unido', dial: '44', lengths: [10], groups: [4, 6], trunk: true },
    { iso: 'PT', name: 'Portugal', dial: '351', lengths: [9], groups: [3, 3, 3] },
    { iso: 'NL', name: 'Países Bajos', dial: '31', lengths: [9], groups: [1, 4, 4], trunk: true },
    { iso: 'CH', name: 'Suiza', dial: '41', lengths: [9], groups: [2, 3, 2, 2], trunk: true },
    { iso: 'RU', name: 'Rusia', dial: '7', lengths: [10], groups: [3, 3, 4], trunk: true },
    { iso: 'IL', name: 'Israel', dial: '972', lengths: [9], groups: [2, 3, 4], trunk: true },
    { iso: 'CN', name: 'China', dial: '86', lengths: [11], groups: [3, 4, 4] },
    { iso: 'JP', name: 'Japón', dial: '81', lengths: [10], groups: [2, 4, 4], trunk: true },
    { iso: 'KR', name: 'Corea del Sur', dial: '82', lengths: [9, 10], groups: [2, 4, 4], trunk: true },
    { iso: 'IN', name: 'India', dial: '91', lengths: [10], groups: [5, 5], trunk: true },
    { iso: 'AU', name: 'Australia', dial: '61', lengths: [9], groups: [3, 3, 3], trunk: true }
];

const BY_ISO = new Map(COUNTRIES.map((country) => [country.iso, country]));

/* Longest code first. Country codes are prefix-free, so this is exact. */
const BY_DIAL = [...COUNTRIES].sort((a, b) => b.dial.length - a.dial.length);

export function countryByIso(iso) {
    return BY_ISO.get(String(iso || '').toUpperCase()) || null;
}

export function flagEmoji(iso) {
    return String(iso || '')
        .toUpperCase()
        .replace(/[A-Z]/g, (letter) => String.fromCodePoint(127397 + letter.charCodeAt(0)));
}

function lengthsText(lengths) {
    if (lengths.length === 1) return `${lengths[0]}`;
    if (lengths.length === 2) return `${lengths[0]} u ${lengths[1]}`;
    return `${lengths[0]} a ${lengths[lengths.length - 1]}`;
}

/* Digits grouped for display; leftover digits join the last group. */
export function formatNational(iso, digits) {
    const country = countryByIso(iso);
    const clean = String(digits || '').replace(/\D/g, '');
    if (!country || !clean) return clean;

    const parts = [];
    let rest = clean;
    for (const size of country.groups) {
        if (!rest) break;
        parts.push(rest.slice(0, size));
        rest = rest.slice(size);
    }
    if (rest) parts[parts.length - 1] += rest;

    return parts.join(country.sep || ' ');
}

function canonical(country, national) {
    return `+${country.dial} ${formatNational(country.iso, national)}`;
}

/*
 * Splits what the customer typed into a country and its national digits.
 * `fallbackIso` is the country picked in the form, used when the number
 * has no "+" or "00" in front.
 */
export function parsePhone(raw, fallbackIso = DEFAULT_COUNTRY) {
    const trimmed = String(raw ?? '').trim();
    let digits = trimmed.replace(/\D/g, '');
    let international = /^[^\d]*\+/.test(trimmed);

    if (!international && digits.startsWith('00') && digits.length > 10) {
        international = true;
        digits = digits.slice(2);
    }

    if (!digits) return { digits: '', international, country: null, national: '' };

    if (international) {
        const country = BY_DIAL.find((entry) => digits.startsWith(entry.dial)) || null;
        let national = country ? digits.slice(country.dial.length) : '';
        if (country?.trunk && national.startsWith('0')) national = national.slice(1);
        return { digits, international, country, national };
    }

    const fallback = countryByIso(fallbackIso) || countryByIso(DEFAULT_COUNTRY);

    /* "504 9999 9999" typed without the "+": still Honduras. */
    if (digits.length === 11 && digits.startsWith('504')) {
        return { digits, international: false, country: countryByIso('HN'), national: digits.slice(3) };
    }

    /* The picked country's code typed again without "+": drop it. */
    let national = digits;
    if (
        fallback.iso !== DEFAULT_COUNTRY &&
        national.startsWith(fallback.dial) &&
        !fallback.lengths.includes(national.length) &&
        fallback.lengths.includes(national.length - fallback.dial.length)
    ) {
        national = national.slice(fallback.dial.length);
    }
    if (fallback.trunk && national.startsWith('0')) national = national.slice(1);

    return { digits, international: false, country: fallback, national };
}

export function validatePhone(raw, fallbackIso = DEFAULT_COUNTRY) {
    const parsed = parsePhone(raw, fallbackIso);

    if (!parsed.digits) {
        return { ok: false, value: '', country: null, error: 'Ingresá tu número de teléfono.' };
    }

    const { country, national } = parsed;

    if (country) {
        if (country.lengths.includes(national.length)) {
            return { ok: true, value: canonical(country, national), country: country.iso, error: '' };
        }

        if (!parsed.international && country.iso === DEFAULT_COUNTRY) {
            return {
                ok: false,
                value: '',
                country: country.iso,
                error:
                    'Revisá tu número: uno de Honduras tiene 8 dígitos. ' +
                    'Si es de otro país, elegí el país o escribilo con su código (+1, +34…).'
            };
        }

        return {
            ok: false,
            value: '',
            country: country.iso,
            error:
                `Revisá tu número: uno de ${country.name} (+${country.dial}) tiene ` +
                `${lengthsText(country.lengths)} dígitos después del código.`
        };
    }

    /* A "+" code that isn't in our list: accept any E.164-sized number. */
    if (parsed.digits.length >= 8 && parsed.digits.length <= 15) {
        return { ok: true, value: `+${parsed.digits}`, country: null, error: '' };
    }

    return {
        ok: false,
        value: '',
        country: null,
        error: 'Revisá tu número: con el código de país debería tener entre 8 y 15 dígitos.'
    };
}

export function isValidPhone(raw) {
    return validatePhone(raw).ok;
}

/*
 * Canonical form for valid numbers; best-effort "+<digits>" otherwise
 * (an old record with a broken number still shows what was typed).
 */
export function normalizePhone(raw) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) return '';

    const result = validatePhone(trimmed);
    if (result.ok) return result.value;

    const digits = trimmed.replace(/\D/g, '');
    return digits ? `+${digits}` : '';
}
