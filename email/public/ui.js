/*
 * public/ui.js — small DOM helpers for the mail page.
 *
 * Everything that comes from an email (names, subjects, snippets, file
 * names) is put on the page as text (textContent / text nodes), never as
 * HTML. The message body itself is only ever shown inside the sandboxed
 * <iframe>, from the server's cleaned /render/ page.
 */

export const $ = (id) => document.getElementById(id);

/* h('div', { class: 'x', text: 'hi', onclick: fn, title: 't', data: { id: 1 } }, child, ...) */
export function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'data') Object.entries(v).forEach(([dk, dv]) => { el.dataset[dk] = dv; });
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'value' || k === 'selected') el[k] = v;
        else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) {
        if (c == null || c === false) continue;
        el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
}

export function toast(message, type = '') {
    const el = h('div', { class: `toast ${type}`, role: type === 'error' ? 'alert' : 'status', text: message });
    $('toasts').append(el);
    setTimeout(() => el.remove(), type === 'error' ? 7000 : 3800);
}

/*
 * dialog({ eyebrow, title, text, ok, danger, input: { type, value, placeholder, autocomplete } })
 * resolves to true / the input's value, or false if cancelled.
 */
export function dialog({ eyebrow = 'CONFIRMAR', title, text = '', ok = 'ACEPTAR', danger = false, input = null }) {
    const root = $('dialog');
    const box = root.querySelector('.dialog');
    const inp = $('dialogInput');
    $('dialogEyebrow').textContent = eyebrow;
    $('dialogTitle').textContent = title;
    $('dialogText').textContent = text;
    $('dialogOk').textContent = ok;
    box.classList.toggle('danger-dialog', danger);
    inp.hidden = !input;
    if (input) {
        inp.type = input.type || 'text';
        inp.value = input.value || '';
        inp.placeholder = input.placeholder || '';
        inp.autocomplete = input.autocomplete || 'off';
    }
    root.hidden = false;
    (input ? inp : $('dialogOk')).focus();

    return new Promise((resolve) => {
        const done = (val) => {
            root.hidden = true;
            $('dialogOk').removeEventListener('click', onOk);
            $('dialogCancel').removeEventListener('click', onCancel);
            root.removeEventListener('keydown', onKey);
            resolve(val);
        };
        const onOk = () => done(input ? inp.value : true);
        const onCancel = () => done(false);
        const onKey = (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); onCancel(); }
            if (e.key === 'Enter' && (input || document.activeElement === $('dialogOk'))) { e.preventDefault(); onOk(); }
        };
        $('dialogOk').addEventListener('click', onOk);
        $('dialogCancel').addEventListener('click', onCancel);
        root.addEventListener('keydown', onKey);
    });
}

const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

export function fmtDate(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return 'ayer';
    if (d.getFullYear() === now.getFullYear()) return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)}`;
}

export function fmtFull(ts) {
    if (!ts) return '';
    return new Date(ts).toLocaleString('es-HN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function fmtSize(n) {
    if (!n) return '0 KB';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / 1048576).toFixed(n < 10 * 1048576 ? 1 : 0)} MB`;
}

export const person = (p) => (p?.name || p?.address || '(sin remitente)');
export const personFull = (p) => (p?.name && p?.address ? `${p.name} <${p.address}>` : p?.address || p?.name || '');

export function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
