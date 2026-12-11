/*
 * js/phone-input.js
 *
 * The sign-up phone field: a country picker (Honduras by default)
 * next to the number, formatted while typing ("9999-9999",
 * "305 555 1234"). Pasting or typing a number with "+code" picks the
 * country by itself. The rules live in lib/phone.js, shared with the
 * server, so what passes here also passes there.
 */

import {
    COUNTRIES,
    DEFAULT_COUNTRY,
    countryByIso,
    flagEmoji,
    formatNational,
    parsePhone,
    validatePhone
} from '../lib/phone.js';

const OTHER = 'OTHER';

function escapeHtml(text) {
    return String(text).replace(/[&<>"']/g, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
}

function optionsHtml() {
    return (
        COUNTRIES.map((country) =>
            `<option value="${country.iso}">${flagEmoji(country.iso)} ${escapeHtml(country.name)} (+${country.dial})</option>`
        ).join('') +
        `<option value="${OTHER}">🌐 Otro país (escribí +código)</option>`
    );
}

function placeholderFor(iso) {
    if (iso === OTHER) return '+ código y número';
    const country = countryByIso(iso);
    const sample = '9'.repeat(country.lengths[country.lengths.length - 1]);
    return formatNational(iso, sample);
}

/* Puts the caret after the same number of digits it had before. */
function caretAfterDigits(text, count) {
    if (count <= 0) return text.startsWith('+') ? 1 : 0;
    let seen = 0;
    for (let index = 0; index < text.length; index += 1) {
        if (/\d/.test(text[index])) seen += 1;
        if (seen === count) return index + 1;
    }
    return text.length;
}

/*
 * Turns a plain <input type="tel"> into the phone field. Returns
 * { validate(), setValue(raw), showError(text), clearError() }.
 */
export function enhancePhoneInput(input, { initial = '' } = {}) {
    if (!input || input.dataset.phoneField === 'on') return input?._phoneField || null;
    input.dataset.phoneField = 'on';

    const wrap = document.createElement('div');
    wrap.className = 'phone-field';
    input.parentNode.insertBefore(wrap, input);

    const picker = document.createElement('div');
    picker.className = 'phone-country';
    picker.innerHTML =
        `<span class="phone-country-label" aria-hidden="true"></span>` +
        `<select aria-label="País del número">${optionsHtml()}</select>`;
    wrap.append(picker, input);

    const hint = document.createElement('small');
    hint.className = 'phone-hint';
    hint.id = `${input.id || 'phone'}Hint`;
    hint.setAttribute('aria-live', 'polite');
    wrap.after(hint);
    input.setAttribute('aria-describedby', hint.id);
    input.setAttribute('inputmode', 'tel');

    const select = picker.querySelector('select');
    const label = picker.querySelector('.phone-country-label');

    function setCountry(iso) {
        select.value = iso;
        if (iso === OTHER) {
            label.textContent = '🌐 +';
        } else {
            const country = countryByIso(iso);
            label.textContent = `${flagEmoji(iso)} +${country.dial}`;
        }
        input.placeholder = placeholderFor(iso);
    }

    function currentText() {
        const iso = select.value;
        const text = input.value.trim();
        if (iso === OTHER && text && !text.startsWith('+')) return `+${text}`;
        return text;
    }

    function reformat() {
        const raw = input.value;
        const caret = input.selectionStart ?? raw.length;
        const digitsBefore = raw.slice(0, caret).replace(/\D/g, '').length;
        const typedPlus = /^\s*(\+|00)/.test(raw);

        let next = raw;
        let skipped = 0;

        if (typedPlus) {
            const parsed = parsePhone(raw);
            if (parsed.country) {
                setCountry(parsed.country.iso);
                next = formatNational(parsed.country.iso, parsed.national);
                skipped = parsed.digits.length - parsed.national.length;
            } else {
                setCountry(OTHER);
                next = `+${parsed.digits}`;
            }
        } else if (select.value === OTHER) {
            const digits = raw.replace(/\D/g, '');
            next = digits ? `+${digits}` : '';
        } else {
            const parsed = parsePhone(raw, select.value);
            if (parsed.country && parsed.country.iso !== select.value) setCountry(parsed.country.iso);
            next = formatNational(select.value, parsed.national);
            skipped = parsed.digits.length - parsed.national.length;
        }

        if (next !== raw) {
            input.value = next;
            if (document.activeElement === input) {
                const position = caretAfterDigits(next, Math.max(0, digitsBefore - skipped));
                input.setSelectionRange(position, position);
            }
        }

        if (hint.classList.contains('error')) check();
    }

    function showError(text) {
        hint.textContent = text;
        hint.classList.add('error');
        input.setAttribute('aria-invalid', 'true');
    }

    function clearError() {
        hint.textContent = '';
        hint.classList.remove('error');
        input.removeAttribute('aria-invalid');
    }

    function validate() {
        const iso = select.value === OTHER ? DEFAULT_COUNTRY : select.value;
        return validatePhone(currentText(), iso);
    }

    function check() {
        if (!input.value.trim()) {
            clearError();
            return null;
        }
        const result = validate();
        if (result.ok) clearError();
        else showError(result.error);
        return result;
    }

    function setValue(raw) {
        clearError();
        const result = validatePhone(raw);
        if (!String(raw || '').trim()) {
            setCountry(DEFAULT_COUNTRY);
            input.value = '';
            return;
        }
        if (result.ok && result.country) {
            const parsed = parsePhone(result.value);
            setCountry(result.country);
            input.value = formatNational(result.country, parsed.national);
        } else if (result.ok) {
            setCountry(OTHER);
            input.value = result.value;
        } else {
            /* A broken old number: show its digits under Honduras so the
               message says what is missing. */
            setCountry(DEFAULT_COUNTRY);
            input.value = String(raw).replace(/\D/g, '');
            showError(result.error);
        }
    }

    select.addEventListener('change', () => {
        setCountry(select.value);
        reformat();
        input.focus();
    });
    input.addEventListener('input', reformat);
    input.addEventListener('blur', check);

    setCountry(DEFAULT_COUNTRY);
    if (initial) setValue(initial);

    const api = { validate, setValue, showError, clearError, check, input };
    input._phoneField = api;
    return api;
}

