/*
 * CONFIGURACIÓN > MENSAJES DEL BOT: todos los textos que manda el bot, para
 * editarlos. Se guardan en settings/botConfig.messages, que el bot escucha en
 * vivo; los de fábrica están en js/bot-messages.js.
 */
import { MESSAGES, MESSAGE_GROUPS, MESSAGE_MAX, VARIABLES, messageError, readMessages, sampleOf, textOf } from './bot-messages.js';
import { esc } from './html-safety.js';
import { $, $$, closeModal, fs, logAction, modal } from './panel.js';
import { confirmDialog, toast, withBusy } from './ui.js';

// Desde esta versión el bot usa lo que se escribe acá.
const SINCE = [3, 6];

/* `version` es la del bot instalado ("3.5.0"), según su último latido. */
export function noteBotVersion(version) {
    const [major, minor] = String(version || '').split('.').map(Number);
    const old = Number.isInteger(major) && Number.isInteger(minor) && (major < SINCE[0] || (major === SINCE[0] && minor < SINCE[1]));
    $('#botMessagesOld').hidden = !old;
    if (old) $('#botMessagesOld').textContent = `El bot instalado es el v${version}. Lo que cambiés acá se usa cuando se actualice al v${SINCE.join('.')}.0.`;
}

const ref = () => fs.doc(fs.db, 'settings', 'botConfig');
let saved = {};
let group = 'cliente';

/* *negrita*, _cursiva_ y ~tachado~, como en WhatsApp. */
const whatsappHtml = (text) =>
    esc(text)
        .replace(/\*([^*\n]+)\*/g, '<b>$1</b>')
        .replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,])/gm, '$1<i>$2</i>')
        .replace(/~([^~\n]+)~/g, '<s>$1</s>')
        .replace(/https:\/\/[^\s<]+/g, '<u>$&</u>');

export function showBotMessages(raw) {
    saved = readMessages(raw);
    render();
}

function render() {
    $('#botMessageGroups').innerHTML = Object.entries(MESSAGE_GROUPS)
        .map(([key, label]) => `<button type="button" class="filter${key === group ? ' active' : ''}" data-group="${key}" aria-pressed="${key === group}">${label}</button>`)
        .join('');
    $('#botMessageList').innerHTML = Object.entries(MESSAGES)
        .filter(([, message]) => message.group === group)
        .map(([key, message]) => `<button type="button" class="bot-message" data-message="${key}">
            <strong>${esc(message.title)}</strong><span>${esc(message.when)}</span>${saved[key] ? '<b>EDITADO</b>' : '<b></b>'}</button>`)
        .join('');
}

function openMessage(key) {
    const message = MESSAGES[key];
    modal(`
        <span class="eyebrow">MENSAJES DEL BOT</span>
        <h2>${esc(message.title)}</h2>
        ${message.when ? `<p class="settings-description">${esc(message.when)}</p>` : ''}
        <form id="messageForm">
            <label>MENSAJE<textarea name="text" rows="11" maxlength="${MESSAGE_MAX}" required spellcheck="true">${esc(textOf(key, saved))}</textarea></label>
            ${message.vars.length ? `<div class="message-vars"><span>Tocá un dato para ponerlo en el mensaje:</span>${message.vars.map((name) => `<button type="button" data-var="${name}" title="{${name}}">${esc(VARIABLES[name][0])}</button>`).join('')}</div>` : ''}
            <p class="message-error" role="alert" hidden></p>
            <div class="wa"><small>ASÍ LE LLEGA</small><div class="wa-bubble"></div></div>
            <button class="primary" type="submit">GUARDAR MENSAJE</button>
            ${saved[key] ? '<button class="ghost" type="button" id="resetMessage">VOLVER AL ORIGINAL</button>' : ''}
        </form>`);
    const form = $('#messageForm');
    const area = form.elements.text;
    const refresh = () => {
        const error = messageError(key, area.value);
        const box = form.querySelector('.message-error');
        box.textContent = error;
        box.hidden = !error;
        form.querySelector('.wa-bubble').innerHTML = whatsappHtml(sampleOf(key, area.value));
    };
    area.oninput = refresh;
    refresh();
    $$('#messageForm [data-var]').forEach((button) => {
        button.onclick = () => {
            area.setRangeText(`{${button.dataset.var}}`, area.selectionStart, area.selectionEnd, 'end');
            area.focus();
            refresh();
        };
    });
    form.onsubmit = async (event) => {
        event.preventDefault();
        const text = area.value.replace(/\r\n?/g, '\n').trim();
        const error = messageError(key, text);
        if (error) return toast(error, 'error');
        // Igual al de fábrica: no hace falta guardarlo.
        const same = text === MESSAGES[key].text;
        await store(key, same ? null : text, form.querySelector('.primary'), 'Mensaje guardado.');
    };
    if (saved[key]) $('#resetMessage').onclick = async (event) => {
        if (!(await confirmDialog({ title: '¿VOLVER AL ORIGINAL?', message: 'Se borra lo que escribieron y el bot manda el mensaje de siempre.', confirmLabel: 'VOLVER AL ORIGINAL' }))) return;
        await store(key, null, event.target, 'Listo, volvió al original.');
    };
}

async function store(key, text, button, success) {
    const ok = await withBusy(button, 'GUARDANDO...', async () => {
        // Sin el documento, updateDoc falla: se crea primero.
        await fs.setDoc(ref(), { updatedAt: fs.serverTimestamp() }, { merge: true });
        await fs.updateDoc(ref(), { [`messages.${key}`]: text ?? fs.deleteField() });
    }, { success, error: 'No se pudo guardar el mensaje.' });
    if (!ok) return;
    const { [key]: _old, ...rest } = saved;
    saved = text ? { ...rest, [key]: text } : rest;
    logAction('botSettings', { type: 'settings', id: 'botConfig', label: `Mensaje: ${MESSAGES[key].title}` }, text ? text.slice(0, 200) : 'Volvió al original');
    render();
    closeModal();
}

export function setupBotMessages() {
    $('#botMessages').addEventListener('click', (event) => {
        const at = (selector) => event.target.closest(selector);
        if (at('[data-group]')) {
            group = at('[data-group]').dataset.group;
            render();
        } else if (at('[data-message]')) openMessage(at('[data-message]').dataset.message);
    });
}
