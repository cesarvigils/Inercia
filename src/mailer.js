'use strict';
/*
 * src/mailer.js
 *
 * Sending. The message is built once (nodemailer's MailComposer) and
 * handed to the server's own sendmail (Exim). Mail that leaves this way
 * comes from the hosting server's IP, which inerciahn.com's SPF record
 * lists, and Exim adds the domain's DKIM signature, so Gmail and others
 * accept it. A copy (with Bcc kept) goes to the account's Sent folder.
 *
 * Everything that comes from the browser is checked here: the From must
 * be one of the domain's own accounts, every address must parse and
 * look like a real address (never starting with "-", so nothing can be
 * read as a sendmail option), header fields can't carry line breaks,
 * and sizes and counts are capped.
 */

const crypto = require('node:crypto');
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const addressparser = require('nodemailer/lib/addressparser');
const config = require('./config');
const { HttpError } = require('./http');
const maildir = require('./maildir');
const message = require('./message');

const ADDRESS_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

const oneLine = (s, max) => String(s ?? '').replace(/[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, max);

function parseRecipients(value, label) {
    if (value == null || value === '') return [];
    if (typeof value !== 'string' || value.length > 10_000) throw new HttpError(400, `Revisá el campo ${label}.`);
    const list = addressparser(value, { flatten: true }).filter(a => a.address || a.name);
    return list.map(a => {
        const address = String(a.address || '').trim();
        if (!ADDRESS_RE.test(address) || address.startsWith('-') || address.length > 254) {
            throw new HttpError(400, `"${oneLine(a.address || a.name, 80)}" no es una dirección válida (${label}).`);
        }
        return { name: oneLine(a.name, 120), address };
    });
}

function decodeAttachments(list) {
    if (list == null) return [];
    if (!Array.isArray(list) || list.length > config.maxAttachments) {
        throw new HttpError(400, `Máximo ${config.maxAttachments} adjuntos por mensaje.`);
    }
    let total = 0;
    return list.map((a, i) => {
        if (!a || typeof a.data !== 'string' || !/^[A-Za-z0-9+/=\s]*$/.test(a.data)) throw new HttpError(400, 'Adjunto no válido.');
        const content = Buffer.from(a.data, 'base64');
        total += content.length;
        if (total > config.maxAttachmentBytes) {
            throw new HttpError(413, `Los adjuntos no pueden pasar de ${Math.round(config.maxAttachmentBytes / 1048576)} MB en total.`);
        }
        const type = /^[\w.+-]+\/[\w.+-]+$/.test(a.contentType || '') ? a.contentType : 'application/octet-stream';
        return { filename: message.cleanFilename(a.filename) || `adjunto-${i + 1}`, contentType: type, content };
    });
}

function htmlBody(text) {
    const inner = message.textToHtml(text).replace(/\r?\n/g, '<br>');
    return '<!doctype html><html><body style="margin:0;padding:0">' +
        `<div style="font-family:Helvetica,Arial,sans-serif;font-size:14px;line-height:1.6;color:#161616">${inner}</div>` +
        '</body></html>';
}

let transport = null;
function getTransport() {
    transport ??= nodemailer.createTransport({ sendmail: true, path: config.sendmailPath, newline: 'unix' });
    return transport;
}

async function build(fields, { keepBcc }) {
    const mail = new MailComposer(fields).compile();
    mail.keepBcc = keepBcc;
    return mail.build();
}

/*
 * send(body, user) — body: { from, to, cc, bcc, subject, text,
 *   attachments: [{ filename, contentType, data(base64) }],
 *   replyTo: <message id being answered>, forwardOf: <message id>,
 *   includeOriginalAttachments: bool }
 */
async function send(body) {
    const account = await maildir.getAccount(body.from);
    const to = parseRecipients(body.to, 'PARA');
    const cc = parseRecipients(body.cc, 'CC');
    const bcc = parseRecipients(body.bcc, 'CCO');
    const all = [...to, ...cc, ...bcc];
    if (!all.length) throw new HttpError(400, 'Agregá al menos un destinatario.');
    if (all.length > config.maxRecipients) throw new HttpError(400, `Máximo ${config.maxRecipients} destinatarios por mensaje.`);

    const subject = oneLine(body.subject, 500);
    const text = typeof body.text === 'string' ? body.text.slice(0, 500_000) : '';
    const attachments = decodeAttachments(body.attachments);

    const fields = {
        from: { name: config.fromName, address: account.address },
        to, cc, bcc, subject, text,
        html: htmlBody(text),
        attachments,
        date: new Date(),
        messageId: `<${crypto.randomUUID()}@${account.domain}>`,
        headers: { 'X-Mailer': 'Inercia Correo' }
    };

    let original = null;
    const refId = body.replyTo || body.forwardOf;
    if (refId) {
        original = await maildir.fileForId(refId);
        const parsed = await message.parse(refId, await maildir.readRaw(refId));
        if (body.replyTo && parsed.messageId) {
            fields.inReplyTo = parsed.messageId;
            const refs = Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : [];
            fields.references = [...refs, parsed.messageId].slice(-20).join(' ');
        }
        if (body.forwardOf && body.includeOriginalAttachments) {
            let total = attachments.reduce((n, a) => n + a.content.length, 0);
            for (const a of parsed.attachments || []) {
                total += a.content.length;
                if (total > config.maxAttachmentBytes) throw new HttpError(413, 'Los adjuntos del original más los nuevos pasan del límite.');
                attachments.push({ filename: message.cleanFilename(a.filename) || 'adjunto', contentType: a.contentType, content: a.content });
            }
        }
    }

    const raw = await build(fields, { keepBcc: false });
    const copy = await build(fields, { keepBcc: true });

    try {
        await getTransport().sendMail({
            envelope: { from: account.address, to: all.map(a => a.address) },
            raw
        });
    } catch (e) {
        console.error('[correo] sendmail failed', e);
        throw new HttpError(502, 'El servidor de correo no aceptó el mensaje. Probá de nuevo en un momento; si sigue fallando, revisá el registro de Exim en cPanel.');
    }

    let sentId = null;
    try {
        sentId = await maildir.store(account, 'Sent', copy, 'S');
    } catch (e) {
        console.error('[correo] could not store Sent copy', e);
    }
    if (original) {
        await maildir.setFlags(refId, { add: body.replyTo ? 'R' : 'P' }).catch(() => {});
    }
    return { messageId: fields.messageId, sentId, recipients: all.length };
}

module.exports = { send, parseRecipients, _test: { ADDRESS_RE, decodeAttachments, oneLine } };
