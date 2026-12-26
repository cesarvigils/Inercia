'use strict';
/*
 * src/message.js
 *
 * Opening a message: parse it (mailparser), clean its HTML (sanitize-html)
 * and hand the viewer a short-lived signed link to it.
 *
 * Email HTML is the riskiest thing this app touches, so it gets three
 * independent layers:
 *   1. sanitize-html removes scripts, event handlers, forms, iframes,
 *      objects and any javascript:/vbscript: link.
 *   2. The cleaned page is served from /render/<token> with its own CSP:
 *      no scripts at all, no network except (only if you ask) images, and
 *      `sandbox`, which gives it an opaque origin with no access to this
 *      app, its storage or its session.
 *   3. The <iframe> that shows it is sandboxed too (no allow-scripts,
 *      no allow-same-origin).
 * Remote images are blocked by default (they are how senders track
 * opens); the viewer offers a button to load them for one message.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { simpleParser } = require('mailparser');
const sanitizeHtml = require('sanitize-html');
const config = require('./config');
const { HttpError } = require('./http');

/* ---------------- signing key ---------------- */

function loadSecret() {
    fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    const file = path.join(config.dataDir, 'render.key');
    try {
        const key = fs.readFileSync(file);
        if (key.length >= 32) return key;
    } catch { /* first start */ }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(file, key, { mode: 0o600 });
    return key;
}
let secret = null;
const getSecret = () => (secret ??= loadSecret());

function sign(data) {
    return crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
}

function renderToken(messageId, uid) {
    const body = Buffer.from(JSON.stringify({ m: messageId, u: uid, e: Date.now() + 10 * 60_000 })).toString('base64url');
    return `${body}.${sign(body)}`;
}

function verifyRenderToken(token) {
    const [body, sig, extra] = String(token || '').split('.');
    if (!body || !sig || extra !== undefined) throw new HttpError(403, 'Enlace no válido.');
    const want = Buffer.from(sign(body));
    const got = Buffer.from(sig);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) throw new HttpError(403, 'Enlace no válido.');
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof data.e !== 'number' || data.e < Date.now()) throw new HttpError(403, 'El enlace venció; volvé a abrir el mensaje.');
    return data;
}

/* ---------------- parsing ---------------- */

const parseCache = new Map(); // message id -> parsed (small LRU)

async function parse(id, raw) {
    const hit = parseCache.get(id);
    if (hit) return hit;
    const parsed = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true, maxHtmlLengthToParse: 10 * 1024 * 1024 });
    parseCache.set(id, parsed);
    if (parseCache.size > 40) parseCache.delete(parseCache.keys().next().value);
    return parsed;
}

const addr = (v) => (v?.value || []).map(a => ({ name: a.name || '', address: a.address || '' })).slice(0, 100);

function attachmentList(parsed) {
    return (parsed.attachments || []).map((a, index) => ({
        index,
        filename: cleanFilename(a.filename) || `adjunto-${index + 1}`,
        contentType: a.contentType || 'application/octet-stream',
        size: a.size || a.content?.length || 0,
        inline: a.contentDisposition === 'inline' && !!a.cid,
        cid: a.cid || null
    }));
}

function cleanFilename(name) {
    return String(name || '')
        .split(/[\\/]/).pop()
        .replace(/[\u0000-\u001f\u007f"]+/g, '_')
        .replace(/^\.+/, '')
        .slice(0, 150);
}

function snippetOf(parsed) {
    // From the HTML when there is one: mailparser's own HTML-to-text
    // capitalizes headings, which reads oddly in a one-line preview.
    const text = parsed.html
        ? sanitizeHtml(parsed.html.replace(/<br\s*\/?>|<\/(p|div|h[1-6]|td|th|tr|li|table|blockquote)>/gi, ' $&'), { allowedTags: [], allowedAttributes: {} }).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        : parsed.text || '';
    return text.replace(/\s+/g, ' ').trim().slice(0, 220);
}

/* ---------------- HTML ---------------- */

const SAFE_TAGS = sanitizeHtml.defaults.allowedTags.concat([
    'img', 'center', 'font', 'span', 'div', 'style', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
    'colgroup', 'col', 'caption', 'hr', 'br', 'u', 's', 'strike', 'sub', 'sup', 'small', 'big', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'
]);

const SAFE_ATTRS = ['style', 'class', 'align', 'valign', 'width', 'height', 'bgcolor', 'background', 'border', 'cellpadding',
    'cellspacing', 'dir', 'color', 'face', 'size', 'colspan', 'rowspan', 'title', 'lang', 'role', 'aria-label', 'aria-hidden'];

function cleanHtml(html, inlineImages) {
    let remoteImages = false;
    const out = sanitizeHtml(html, {
        allowedTags: SAFE_TAGS,
        allowVulnerableTags: true, // <style>: harmless here, the page can't run scripts (CSP + sandbox)
        allowedAttributes: { '*': SAFE_ATTRS, a: ['href', 'name', 'target', 'rel'], img: ['src', 'alt', 'width', 'height'] },
        allowedSchemes: ['http', 'https', 'mailto', 'tel'],
        allowedSchemesByTag: { img: ['http', 'https', 'data', 'cid'] },
        allowProtocolRelative: false,
        disallowedTagsMode: 'discard',
        nonTextTags: ['script', 'textarea', 'option', 'noscript', 'title', 'head', 'iframe', 'object', 'embed', 'form', 'svg', 'math'],
        transformTags: {
            a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer nofollow' } }),
            img: (tagName, attribs) => {
                let src = attribs.src || '';
                if (src.startsWith('cid:')) src = inlineImages.get(src.slice(4).replace(/^<|>$/g, '')) || '';
                else if (/^https?:/i.test(src)) remoteImages = true;
                else if (!/^data:image\/(png|jpe?g|gif|webp|bmp);base64,/i.test(src)) src = '';
                return { tagName, attribs: { ...attribs, src } };
            }
        }
    });
    return { html: out, remoteImages };
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function textToHtml(text) {
    return escapeHtml(text).replace(/\bhttps?:\/\/[^\s<>"']+/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${u}</a>`);
}

function inlineImageMap(parsed) {
    const map = new Map();
    let budget = 8 * 1024 * 1024;
    for (const a of parsed.attachments || []) {
        if (!a.cid || !/^image\/(png|jpe?g|gif|webp|bmp)$/i.test(a.contentType || '')) continue;
        if (a.content.length > budget) continue;
        budget -= a.content.length;
        map.set(a.cid, `data:${a.contentType};base64,${a.content.toString('base64')}`);
    }
    return map;
}

function renderDocument(parsed) {
    const body = parsed.html
        ? cleanHtml(parsed.html, inlineImageMap(parsed)).html
        : `<div class="plain">${textToHtml(parsed.text || '')}</div>`;
    return '<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
        '<base target="_blank"><style>' +
        'html{background:#fff}body{margin:0;padding:22px 26px;color:#161616;font:14px/1.6 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;word-wrap:break-word;overflow-wrap:anywhere}' +
        'img{max-width:100%;height:auto}table{max-width:100%}a{color:#c26800}' +
        '.plain{white-space:pre-wrap;font:14px/1.6 ui-monospace,Menlo,Consolas,monospace}blockquote{margin:0 0 0 6px;padding-left:12px;border-left:3px solid #ddd;color:#555}' +
        `</style></head><body>${body}</body></html>`;
}

function renderCsp(allowImages) {
    return [
        "default-src 'none'",
        "style-src 'unsafe-inline'",
        `img-src data:${allowImages ? ' https: http:' : ''}`,
        'font-src data:',
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'self'",
        'sandbox allow-popups allow-popups-to-escape-sandbox'
    ].join('; ');
}

function hasRemoteImages(parsed) {
    if (!parsed.html) return false;
    return cleanHtml(parsed.html, new Map()).remoteImages;
}

module.exports = {
    parse, addr, attachmentList, snippetOf, renderDocument, renderCsp, hasRemoteImages,
    renderToken, verifyRenderToken, cleanFilename, escapeHtml, textToHtml,
    _test: { cleanHtml }
};
