'use strict';
/*
 * app.js — Inercia Correo (email.inerciahn.com)
 *
 * One page to read and send mail for every @inerciahn.com account.
 * Runs as a cPanel Node.js app (Phusion Passenger starts this file).
 *
 *   /                      the page (public/)
 *   /api/*                 JSON API; every call needs a Firebase ID token of
 *                          an enabled admin (src/auth.js)
 *   /render/<token>        a message's cleaned HTML for the sandboxed viewer
 *                          (signed 10-minute link, see src/message.js)
 *
 * See README.md for deployment and the security model.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./src/config');
const { HttpError, baseHeaders, json, readJson, clientIp, Limiter, fail } = require('./src/http');
const { requireAdmin } = require('./src/auth');
const maildir = require('./src/maildir');
const message = require('./src/message');
const mailer = require('./src/mailer');
const accounts = require('./src/accounts');
const { audit, recent } = require('./src/audit');

const limiter = new Limiter();
const PUBLIC = path.join(__dirname, 'public');

/* ---------------- static files (fixed list) ---------------- */

const STATIC = {
    '/': ['index.html', 'text/html; charset=utf-8', 'no-cache'],
    '/index.html': ['index.html', 'text/html; charset=utf-8', 'no-cache'],
    '/app.css': ['app.css', 'text/css; charset=utf-8', 'no-cache'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8', 'no-cache'],
    '/ui.js': ['ui.js', 'text/javascript; charset=utf-8', 'no-cache'],
    '/vendor/firebase.js': ['vendor/firebase.js', 'text/javascript; charset=utf-8', 'no-cache'],
    '/fonts/KenyanCoffeeRg.woff2': ['fonts/KenyanCoffeeRg.woff2', 'font/woff2', 'public, max-age=31536000, immutable'],
    '/favicon.png': ['favicon.png', 'image/png', 'public, max-age=604800'],
    '/robots.txt': ['robots.txt', 'text/plain; charset=utf-8', 'public, max-age=86400']
};
const staticCache = new Map();

function serveStatic(req, res, pathname) {
    const entry = STATIC[pathname];
    if (!entry) return false;
    const [file, type, cache] = entry;
    let body = staticCache.get(file);
    if (!body) {
        try { body = fs.readFileSync(path.join(PUBLIC, file)); } catch { return false; }
        staticCache.set(file, body);
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', cache);
    res.setHeader('Content-Length', body.length);
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
}

/* ---------------- API ---------------- */

const PAGE_SIZE_MAX = 100;

async function accountsFor(scope) {
    if (!scope || scope === 'all') return maildir.listAccounts();
    return [await maildir.getAccount(scope)];
}

const routes = {
    'GET /api/session': async ({ user }) => {
        const list = await maildir.listAccounts();
        return {
            user: { uid: user.uid, email: user.email },
            accounts: list.map(a => ({ address: a.address, local: a.local, domain: a.domain })),
            features: { manageAccounts: await accounts.isAvailable() },
            limits: { attachmentsMB: Math.round(config.maxAttachmentBytes / 1048576), maxAttachments: config.maxAttachments }
        };
    },

    'GET /api/folders': async () => {
        const list = await maildir.listAccounts();
        const out = [];
        for (const a of list) out.push({ account: a.address, folders: await maildir.counts(a) });
        return { accounts: out };
    },

    'GET /api/messages': async ({ url }) => {
        const scope = url.searchParams.get('account') || 'all';
        const folder = url.searchParams.get('folder') || 'INBOX';
        if (!/^[A-Za-z0-9 _\-&+,.]{1,120}$/.test(folder)) throw new HttpError(400, 'Carpeta no válida.');
        const filter = ['all', 'unread', 'flagged', 'attachments'].includes(url.searchParams.get('filter')) ? url.searchParams.get('filter') : 'all';
        const offset = Math.max(0, Math.min(1e6, Number(url.searchParams.get('offset')) || 0));
        const limit = Math.max(1, Math.min(PAGE_SIZE_MAX, Number(url.searchParams.get('limit')) || 50));
        const q = String(url.searchParams.get('q') || '').slice(0, 200);
        const result = await maildir.list({ accounts: await accountsFor(scope), folder, q, filter, offset, limit });
        // snippets for this page only
        await Promise.all(result.items.map(async (m) => {
            if (m.size > 2 * 1024 * 1024) { m.snippet = ''; return; }
            try {
                const parsed = await message.parse(m.id, await maildir.readRaw(m.id));
                m.snippet = message.snippetOf(parsed);
            } catch { m.snippet = ''; }
        }));
        return result;
    },

    'GET /api/message': async ({ url, user }) => {
        const id = url.searchParams.get('id');
        const { account, folder, file } = await maildir.fileForId(id);
        const parsed = await message.parse(id, await maildir.readRaw(id));
        if (url.searchParams.get('peek') !== '1' && !file.flags.includes('S')) {
            await maildir.setFlags(id, { add: 'S' }).catch(() => {});
        }
        return {
            id, account: account.address, folder,
            subject: parsed.subject || '',
            from: message.addr(parsed.from)[0] || { name: '', address: '' },
            to: message.addr(parsed.to),
            cc: message.addr(parsed.cc),
            replyTo: message.addr(parsed.replyTo),
            date: parsed.date ? parsed.date.getTime() : null,
            messageId: parsed.messageId || '',
            flagged: file.flags.includes('F'),
            answered: file.flags.includes('R'),
            text: (parsed.text || '').slice(0, 200_000),
            attachments: message.attachmentList(parsed).filter(a => !a.inline),
            remoteImages: message.hasRemoteImages(parsed),
            spam: /yes/i.test(String(parsed.headers.get('x-spam-flag') || '')),
            render: `/render/${message.renderToken(id, user.uid)}`
        };
    },

    'GET /api/attachment': async ({ url, res, user, req }) => {
        const id = url.searchParams.get('id');
        const index = Number(url.searchParams.get('index'));
        const parsed = await message.parse(id, await maildir.readRaw(id));
        const a = (parsed.attachments || [])[index];
        if (!Number.isInteger(index) || !a) throw new HttpError(404, 'Adjunto no encontrado.');
        audit('attachment', req, user, { id, index });
        const name = message.cleanFilename(a.filename) || `adjunto-${index + 1}`;
        res.statusCode = 200;
        // Always a download, never rendered in this origin.
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Original-Content-Type', String(a.contentType || '').replace(/[^\x20-\x7e]/g, '').slice(0, 100));
        res.end(a.content);
        return undefined;
    },

    'GET /api/raw': async ({ url, res, user, req }) => {
        const id = url.searchParams.get('id');
        const raw = await maildir.readRaw(id);
        audit('raw', req, user, { id });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', 'attachment; filename="mensaje.eml"');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Cache-Control', 'no-store');
        res.end(raw);
        return undefined;
    },

    'POST /api/actions': async ({ body, user, req }) => {
        const ids = Array.isArray(body.ids) ? body.ids.slice(0, 500) : [];
        if (!ids.length) throw new HttpError(400, 'No hay mensajes seleccionados.');
        const action = body.action;
        const results = [];
        for (const id of ids) {
            try {
                if (action === 'seen') await maildir.setFlags(id, { add: 'S' });
                else if (action === 'unseen') await maildir.setFlags(id, { remove: 'S' });
                else if (action === 'flag') await maildir.setFlags(id, { add: 'F' });
                else if (action === 'unflag') await maildir.setFlags(id, { remove: 'F' });
                else if (action === 'move') {
                    if (typeof body.target !== 'string' || !/^[A-Za-z0-9 _\-&+,.]{1,120}$/.test(body.target)) throw new HttpError(400, 'Carpeta no válida.');
                    results.push({ id, newId: await maildir.move(id, body.target) });
                    continue;
                } else if (action === 'delete') {
                    const ref = await maildir.parseId(id);
                    const folders = await maildir.listFolders(ref.account);
                    const special = folders.find(f => f.id === ref.folder)?.special;
                    // Permanent delete only from Trash or Spam; elsewhere it's a move to Trash.
                    if (special === 'Trash' || special === 'Junk') await maildir.destroy(id);
                    else { results.push({ id, newId: await maildir.move(id, 'Trash') }); continue; }
                } else throw new HttpError(400, 'Acción no válida.');
                results.push({ id, ok: true });
            } catch (e) {
                results.push({ id, error: e.message });
            }
        }
        if (action === 'delete' || action === 'move') audit(action, req, user, { count: ids.length, target: body.target });
        return { results };
    },

    'POST /api/empty': async ({ body, user, req }) => {
        // Empty an account's Trash or Spam.
        const account = await maildir.getAccount(body.account);
        if (!['Trash', 'Junk'].includes(body.folder)) throw new HttpError(400, 'Solo se puede vaciar la papelera o el spam.');
        const r = await maildir.list({ accounts: [account], folder: body.folder, offset: 0, limit: 100000 });
        let n = 0;
        for (const m of r.items) { await maildir.destroy(m.id).then(() => n++, () => {}); }
        audit('empty', req, user, { account: account.address, folder: body.folder, count: n });
        return { deleted: n };
    },

    'POST /api/send': async ({ body, user, req }) => {
        if (!limiter.take(`send:${user.uid}`, config.sendsPerHour, 3_600_000)) {
            throw new HttpError(429, 'Enviaste muchos mensajes en poco tiempo. Esperá un rato.');
        }
        const count = ['to', 'cc', 'bcc'].reduce((n, k) => n + (typeof body[k] === 'string' ? body[k].split(/[,;]/).filter(s => s.trim()).length : 0), 0);
        if (!limiter.take(`rcpt:${user.uid}`, config.recipientsPerHour, 3_600_000, Math.max(1, count))) {
            throw new HttpError(429, 'Llegaste al límite de destinatarios por hora.');
        }
        const r = await mailer.send(body);
        audit('send', req, user, { from: body.from, recipients: r.recipients, messageId: r.messageId });
        return r;
    },

    'GET /api/accounts': async () => {
        if (!(await accounts.isAvailable())) throw new HttpError(501, 'La administración de cuentas no está disponible en este servidor.');
        return { accounts: await accounts.list(), domains: await accounts.domains() };
    },
    'POST /api/accounts/create': async ({ body, user, req }) => {
        const r = await accounts.create(body);
        audit('account.create', req, user, { address: r.address });
        return r;
    },
    'POST /api/accounts/password': async ({ body, user, req }) => {
        const r = await accounts.setPassword(body);
        audit('account.password', req, user, { address: r.address });
        return r;
    },
    'POST /api/accounts/quota': async ({ body, user, req }) => {
        const r = await accounts.setQuota(body);
        audit('account.quota', req, user, { address: r.address, quotaMB: r.quotaMB });
        return r;
    },
    'POST /api/accounts/delete': async ({ body, user, req }) => {
        if (body.confirm !== body.address) throw new HttpError(400, 'Escribí la dirección completa para confirmar.');
        const r = await accounts.remove(body);
        audit('account.delete', req, user, { address: r.address });
        return r;
    },

    'GET /api/activity': async () => ({ events: recent(300) })
};

/* ---------------- request handling ---------------- */

async function handleApi(req, res, url) {
    const key = `${req.method} ${url.pathname}`;
    const route = routes[key];
    if (!route) throw new HttpError(404, 'No encontrado.');

    // Requests that change something must come from this page.
    if (req.method !== 'GET') {
        const origin = req.headers.origin;
        const localDev = process.env.ALLOW_LOCALHOST === '1' && /^http:\/\/localhost(:\d+)?$/.test(origin || '');
        if (origin && origin !== config.publicOrigin && !localDev) {
            throw new HttpError(403, 'Origen no permitido.');
        }
        if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) {
            throw new HttpError(403, 'Origen no permitido.');
        }
    }

    let user;
    try {
        user = await requireAdmin(req);
    } catch (e) {
        if (e.status === 401 || e.status === 403) {
            // Slow down anyone guessing: 30 refused calls per 10 min per IP.
            if (!limiter.take(`deny:${req.ip}`, 30, 600_000)) throw new HttpError(429, 'Demasiados intentos. Esperá unos minutos.');
            if (e.status === 403) audit('denied', req, null, { reason: e.code || e.message });
        }
        throw e;
    }
    if (!limiter.take(`api:${user.uid}`, 1200, 300_000)) throw new HttpError(429, 'Demasiadas solicitudes. Esperá un momento.');

    // Log a session at most once per half hour per user.
    if (key === 'GET /api/session' && limiter.take(`session-audit:${user.uid}`, 1, 30 * 60_000)) {
        audit('session', req, user);
    }

    const body = req.method === 'POST' ? await readJson(req, config.maxJsonBytes) : null;
    const out = await route({ req, res, url, user, body });
    if (out !== undefined) json(res, 200, out);
}

async function handleRender(req, res, url) {
    const token = url.pathname.slice('/render/'.length);
    const data = message.verifyRenderToken(token);
    const parsed = await message.parse(data.m, await maildir.readRaw(data.m));
    const images = url.searchParams.get('images') === '1';
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', message.renderCsp(images));
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.end(message.renderDocument(parsed));
}

/*
 * Let's Encrypt http-01 check for tools/renew-cert.js: only files that
 * script wrote to DATA_DIR/acme, and only token-shaped names.
 */
function serveAcme(res, pathname) {
    const token = pathname.slice('/.well-known/acme-challenge/'.length);
    if (!/^[A-Za-z0-9_-]{10,200}$/.test(token)) throw new HttpError(404, 'No encontrado.');
    let body;
    try { body = fs.readFileSync(path.join(config.dataDir, 'acme', token)); } catch { throw new HttpError(404, 'No encontrado.'); }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(body);
}

const server = http.createServer(async (req, res) => {
    req.ip = clientIp(req);
    baseHeaders(res);
    let url;
    try {
        url = new URL(req.url, 'http://localhost');
    } catch {
        return json(res, 400, { error: 'URL no válida.' });
    }
    try {
        if (!limiter.take(`ip:${req.ip}`, 3000, 300_000)) throw new HttpError(429, 'Demasiadas solicitudes.');
        if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
        if (url.pathname.startsWith('/render/') && req.method === 'GET') return await handleRender(req, res, url);
        if (url.pathname.startsWith('/.well-known/acme-challenge/') && req.method === 'GET') return serveAcme(res, url.pathname);
        if ((req.method === 'GET' || req.method === 'HEAD') && serveStatic(req, res, url.pathname)) return;
        throw new HttpError(404, 'No encontrado.');
    } catch (error) {
        if (url.pathname.startsWith('/render/')) {
            res.statusCode = error.status || 500;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            return res.end(error.status && error.status < 500 ? error.message : 'Error al mostrar el mensaje.');
        }
        return fail(res, error);
    }
});

server.headersTimeout = 30_000;
server.requestTimeout = 120_000;
server.keepAliveTimeout = 5_000;

// Passenger (cPanel) intercepts listen() and wires the app to Apache.
if (process.env.CORREO_NO_LISTEN !== '1') {
    server.listen(config.port, () => console.log(`[correo] listening on ${config.port}`));
}

module.exports = { server, routes };
