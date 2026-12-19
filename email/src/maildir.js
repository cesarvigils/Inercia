'use strict';
/*
 * src/maildir.js
 *
 * Reads and changes the mailboxes cPanel's Dovecot keeps on disk, in
 * Maildir++ format:
 *
 *   ~/mail/<domain>/<user>/            the account (its INBOX)
 *        cur/  new/  tmp/              messages; new/ = not yet seen by a client
 *        .Sent/ .Trash/ .Junk/ ...     subfolders, each with cur/new/tmp
 *        maildirsize                   quota usage (Maildir++)
 *
 * A message file is named "<unique>:2,<flags>", flags being letters in
 * ASCII order: D draft, F flagged, P passed (forwarded), R replied,
 * S seen, T trashed. Marking read, starring or moving a message is a
 * rename(), which Dovecot is built to notice (that is how Maildir works),
 * so IMAP clients and webmail stay in sync with this app.
 *
 * Message ids handed to the browser are opaque: base64url of
 * "<account>\n<folder>\n<unique>". Every id is decoded and checked against
 * the accounts and folders that actually exist on disk, and the unique part
 * against a strict pattern, before any path is built: no id can point
 * outside a real mailbox folder.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const libmime = require('libmime');
const config = require('./config');
const { HttpError } = require('./http');

const UNIQUE_RE = /^[A-Za-z0-9][A-Za-z0-9._,=\-]{0,250}$/;
const LOCAL_RE = /^[a-z0-9][a-z0-9._+-]{0,63}$/i;
const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const FOLDER_RE = /^[A-Za-z0-9 _\-&+,.]{1,120}$/;

/* ---------------- special folders ---------------- */

const SPECIAL = {
    INBOX: { label: 'BANDEJA DE ENTRADA', order: 0 },
    Drafts: { label: 'BORRADORES', order: 1, names: ['Drafts', 'Draft', 'Borradores'] },
    Sent: { label: 'ENVIADOS', order: 2, names: ['Sent', 'Sent Items', 'Sent Messages', 'Enviados'] },
    Archive: { label: 'ARCHIVO', order: 3, names: ['Archive', 'Archives', 'Archivo'] },
    Junk: { label: 'SPAM', order: 4, names: ['Junk', 'spam', 'Spam', 'Junk E-mail', 'Junk Email'] },
    Trash: { label: 'PAPELERA', order: 5, names: ['Trash', 'Deleted Items', 'Deleted Messages', 'Papelera'] }
};

function specialOf(folder) {
    if (folder === 'INBOX') return 'INBOX';
    for (const [key, s] of Object.entries(SPECIAL)) {
        if (s.names && s.names.some(n => n.toLowerCase() === folder.toLowerCase())) return key;
    }
    return null;
}

/* ---------------- accounts ---------------- */

let accountCache = { list: [], expires: 0 };

async function readDirSafe(p) {
    try { return await fsp.readdir(p, { withFileTypes: true }); } catch { return []; }
}

/*
 * Accounts = every <user> listed in ~/etc/<domain>/passwd, plus any
 * ~/mail/<domain>/<user> directory that looks like a mailbox.
 */
async function listAccounts({ fresh = false } = {}) {
    if (!fresh && accountCache.expires > Date.now()) return accountCache.list;
    const found = new Map();
    for (const d of await readDirSafe(config.mailRoot)) {
        if (!d.isDirectory() || !DOMAIN_RE.test(d.name)) continue;
        const domain = d.name.toLowerCase();
        for (const u of await readDirSafe(path.join(config.mailRoot, d.name))) {
            if (!u.isDirectory() || !LOCAL_RE.test(u.name)) continue;
            if (fs.existsSync(path.join(config.mailRoot, d.name, u.name, 'cur'))) {
                found.set(`${u.name.toLowerCase()}@${domain}`, { local: u.name, domain, dir: path.join(config.mailRoot, d.name, u.name) });
            }
        }
        try {
            const passwd = await fsp.readFile(path.join(config.etcRoot, d.name, 'passwd'), 'utf8');
            for (const line of passwd.split('\n')) {
                const local = line.split(':')[0];
                if (local && LOCAL_RE.test(local) && !found.has(`${local.toLowerCase()}@${domain}`)) {
                    found.set(`${local.toLowerCase()}@${domain}`, { local, domain, dir: path.join(config.mailRoot, d.name, local) });
                }
            }
        } catch { /* no passwd file: directory scan is enough */ }
    }
    const list = [...found.entries()]
        .map(([address, a]) => ({ address, ...a }))
        .sort((a, b) => a.address.localeCompare(b.address));
    accountCache = { list, expires: Date.now() + 30_000 };
    return list;
}

async function getAccount(address) {
    const a = (await listAccounts()).find(x => x.address === String(address || '').toLowerCase());
    if (!a) throw new HttpError(404, 'Esa cuenta no existe.');
    return a;
}

/* ---------------- folders ---------------- */

function folderDir(account, folder) {
    return folder === 'INBOX' ? account.dir : path.join(account.dir, `.${folder}`);
}

async function listFolders(account) {
    const out = [{ id: 'INBOX', special: 'INBOX' }];
    for (const d of await readDirSafe(account.dir)) {
        if (!d.isDirectory() || !d.name.startsWith('.') || d.name === '.' || d.name === '..') continue;
        const id = d.name.slice(1);
        if (!FOLDER_RE.test(id) || id.startsWith('.')) continue;
        if (!fs.existsSync(path.join(account.dir, d.name, 'cur'))) continue;
        out.push({ id, special: specialOf(id) });
    }
    // cPanel accounts often have both .Junk (mail programs) and .spam
    // (cPanel's spam box): both are spam, but they need different names.
    const hasSpamBox = out.some(f => f.id === 'spam');
    return out.map(f => ({
        ...f,
        name: f.special === 'Junk' && hasSpamBox && f.id !== 'spam'
            ? 'NO DESEADO'
            : f.special ? SPECIAL[f.special].label : f.id.split('.').pop().toUpperCase(),
        order: f.special ? SPECIAL[f.special].order : 10
    })).sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

async function resolveFolder(account, folderOrSpecial, { create = false } = {}) {
    const folders = await listFolders(account);
    const hit = folders.find(f => f.id === folderOrSpecial) || folders.find(f => f.special === folderOrSpecial);
    if (hit) return hit.id;
    if (create && SPECIAL[folderOrSpecial]?.names) {
        const id = SPECIAL[folderOrSpecial].names[0];
        const dir = folderDir(account, id);
        for (const sub of ['cur', 'new', 'tmp']) await fsp.mkdir(path.join(dir, sub), { recursive: true, mode: 0o700 });
        await fsp.writeFile(path.join(dir, 'maildirfolder'), '', { mode: 0o600 }).catch(() => {});
        await subscribe(account, id);
        return id;
    }
    return null;
}

async function subscribe(account, folderId) {
    const file = path.join(account.dir, 'subscriptions');
    let text = '';
    try { text = await fsp.readFile(file, 'utf8'); } catch { /* new file */ }
    if (!text.split('\n').includes(folderId)) {
        await fsp.appendFile(file, (text && !text.endsWith('\n') ? '\n' : '') + folderId + '\n', { mode: 0o600 });
    }
}

/* ---------------- files and flags ---------------- */

function parseName(name) {
    const i = name.indexOf(':2,');
    const unique = i === -1 ? name : name.slice(0, i);
    const flags = i === -1 ? '' : name.slice(i + 3);
    return { unique, flags };
}

function sizeFromUnique(unique) {
    const m = /,S=(\d+)/.exec(unique);
    return m ? Number(m[1]) : null;
}

async function listFiles(dir) {
    const files = [];
    for (const sub of ['new', 'cur']) {
        let names;
        try { names = await fsp.readdir(path.join(dir, sub)); } catch { continue; }
        for (const name of names) {
            if (name.startsWith('.')) continue;
            const { unique, flags } = parseName(name);
            if (!UNIQUE_RE.test(unique)) continue;
            files.push({ sub, name, unique, flags: sub === 'new' ? '' : flags, isNew: sub === 'new', path: path.join(dir, sub, name) });
        }
    }
    return files;
}

async function locate(dir, unique) {
    for (const sub of ['cur', 'new']) {
        let names;
        try { names = await fsp.readdir(path.join(dir, sub)); } catch { continue; }
        const name = names.find(n => n === unique || n.startsWith(unique + ':'));
        if (name) {
            const p = parseName(name);
            return { sub, name, unique, flags: sub === 'new' ? '' : p.flags, isNew: sub === 'new', path: path.join(dir, sub, name) };
        }
    }
    return null;
}

const normFlags = (s) => [...new Set(s.replace(/[^A-Za-z]/g, ''))].sort().join('');

/* ---------------- ids ---------------- */

function makeId(address, folder, unique) {
    return Buffer.from(`${address}\n${folder}\n${unique}`, 'utf8').toString('base64url');
}

async function parseId(id) {
    if (typeof id !== 'string' || id.length > 600 || !/^[A-Za-z0-9_-]+$/.test(id)) throw new HttpError(400, 'Mensaje no válido.');
    const [address, folder, unique, extra] = Buffer.from(id, 'base64url').toString('utf8').split('\n');
    if (extra !== undefined || !UNIQUE_RE.test(unique || '')) throw new HttpError(400, 'Mensaje no válido.');
    const account = await getAccount(address);
    const folders = await listFolders(account);
    if (!folders.some(f => f.id === folder)) throw new HttpError(404, 'Esa carpeta no existe.');
    return { account, folder, unique, dir: folderDir(account, folder) };
}

async function fileForId(id) {
    const ref = await parseId(id);
    const file = await locate(ref.dir, ref.unique);
    if (!file) throw new HttpError(404, 'El mensaje ya no existe (¿se movió desde otro programa?).');
    return { ...ref, file };
}

/* ---------------- headers (cached) ---------------- */

const headerCache = new Map(); // unique -> summary
const HEADER_CACHE_MAX = 50_000;

function decodeWords(s) {
    try { return libmime.decodeWords(s); } catch { return s; }
}

function parseHeaderBlock(text) {
    const headers = {};
    const unfolded = text.replace(/\r?\n[ \t]+/g, ' ');
    for (const line of unfolded.split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i <= 0) continue;
        const key = line.slice(0, i).trim().toLowerCase();
        if (!(key in headers)) headers[key] = line.slice(i + 1).trim();
    }
    return headers;
}

function parseAddressList(value) {
    if (!value) return [];
    try {
        const addressparser = require('nodemailer/lib/addressparser');
        return addressparser(decodeWords(value), { flatten: true })
            .filter(a => a.address || a.name)
            .slice(0, 100)
            .map(a => ({ name: (a.name || '').slice(0, 200), address: (a.address || '').slice(0, 254) }));
    } catch {
        return [{ name: decodeWords(value).slice(0, 200), address: '' }];
    }
}

async function readHeaderText(p) {
    const fh = await fsp.open(p, 'r');
    try {
        let size = 16 * 1024;
        for (;;) {
            const buf = Buffer.alloc(size);
            const { bytesRead } = await fh.read(buf, 0, size, 0);
            const text = buf.subarray(0, bytesRead).toString('latin1');
            const end = text.search(/\r?\n\r?\n/);
            if (end !== -1) return text.slice(0, end);
            if (bytesRead < size || size >= 256 * 1024) return text;
            size *= 4;
        }
    } finally {
        await fh.close();
    }
}

async function summary(file) {
    const cached = headerCache.get(file.unique);
    if (cached) return cached;
    const raw = await readHeaderText(file.path);
    // Headers are 7-bit by RFC; latin1 keeps bytes intact, then fix UTF-8 if any.
    const text = Buffer.from(raw, 'latin1').toString('utf8');
    const h = parseHeaderBlock(text);
    let size = sizeFromUnique(file.unique);
    let mtime = 0;
    try {
        const st = await fsp.stat(file.path);
        size ??= st.size;
        mtime = st.mtimeMs;
    } catch { /* gone: keep what we have */ }
    const dateHeader = Date.parse(h.date || '');
    const ctype = (h['content-type'] || '').toLowerCase();
    const s = {
        subject: decodeWords(h.subject || '').replace(/[\r\n]+/g, ' ').slice(0, 500),
        from: parseAddressList(h.from)[0] || { name: '', address: '' },
        to: parseAddressList(h.to),
        cc: parseAddressList(h.cc),
        date: Number.isFinite(dateHeader) ? dateHeader : mtime,
        messageId: (h['message-id'] || '').slice(0, 500),
        // A guess from the top-level type; the reader shows the real list.
        hasAttachments: /multipart\/mixed/.test(ctype),
        spamFlag: /^yes/i.test(h['x-spam-flag'] || '') || /^yes/i.test(h['x-spam-status'] || ''),
        size: size || 0
    };
    headerCache.set(file.unique, s);
    if (headerCache.size > HEADER_CACHE_MAX) headerCache.delete(headerCache.keys().next().value);
    return s;
}

function shape(account, folder, file, s) {
    const flags = file.flags;
    return {
        id: makeId(account.address, folder, file.unique),
        account: account.address,
        folder,
        subject: s.subject,
        from: s.from,
        to: s.to.slice(0, 10),
        date: s.date,
        seen: flags.includes('S'),
        flagged: flags.includes('F'),
        answered: flags.includes('R'),
        forwarded: flags.includes('P'),
        draft: flags.includes('D'),
        hasAttachments: s.hasAttachments,
        size: s.size
    };
}

/* ---------------- queries ---------------- */

async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (i < items.length) {
            const n = i++;
            try { out[n] = await fn(items[n], n); } catch { out[n] = null; }
        }
    }));
    return out;
}

/*
 * list({ accounts, folder, q, filter, offset, limit })
 *   accounts: array of account objects (one, or all for the unified view)
 *   folder:   folder id, or a special name (INBOX, Sent, Junk, Trash...)
 *             which is mapped to each account's own folder.
 */
async function list({ accounts, folder, q = '', filter = 'all', offset = 0, limit = 50 }) {
    const rows = [];
    for (const account of accounts) {
        // A special name (Junk, Trash...) covers every folder of that kind.
        const folders = await listFolders(account);
        const fids = SPECIAL[folder] && folder !== 'INBOX'
            ? folders.filter(f => f.special === folder).map(f => f.id)
            : [await resolveFolder(account, folder)].filter(Boolean);
        for (const fid of fids) {
            const files = await listFiles(folderDir(account, fid));
            const sums = await mapLimit(files, 16, f => summary(f));
            files.forEach((f, i) => { if (sums[i]) rows.push(shape(account, fid, f, sums[i])); });
        }
    }

    let items = rows;
    if (filter === 'unread') items = items.filter(m => !m.seen);
    else if (filter === 'flagged') items = items.filter(m => m.flagged);
    else if (filter === 'attachments') items = items.filter(m => m.hasAttachments);

    const terms = String(q).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/\s+/).filter(Boolean).slice(0, 8);
    if (terms.length) {
        const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        items = items.filter(m => {
            const hay = fold(`${m.subject} ${m.from.name} ${m.from.address} ${m.to.map(t => `${t.name} ${t.address}`).join(' ')} ${m.account}`);
            return terms.every(t => hay.includes(t));
        });
    }

    items.sort((a, b) => b.date - a.date);
    const unread = items.filter(m => !m.seen).length;
    const page = items.slice(offset, offset + limit);
    return { total: items.length, unread, offset, limit, items: page };
}

async function counts(account) {
    const folders = await listFolders(account);
    return Promise.all(folders.map(async f => {
        const files = await listFiles(folderDir(account, f.id));
        return { id: f.id, name: f.name, special: f.special, total: files.length, unread: files.filter(x => !x.flags.includes('S')).length };
    }));
}

/* ---------------- changes ---------------- */

async function setFlags(id, { add = '', remove = '' }) {
    const { dir, file } = await fileForId(id);
    let flags = file.flags;
    for (const c of remove) flags = flags.replaceAll(c, '');
    flags = normFlags(flags + add);
    const target = path.join(dir, 'cur', `${file.unique}:2,${flags}`);
    if (target !== file.path) await fsp.rename(file.path, target);
    return flags;
}

async function move(id, targetFolder) {
    const { account, folder, file } = await fileForId(id);
    const target = await resolveFolder(account, targetFolder, { create: true });
    if (!target) throw new HttpError(404, 'Esa carpeta no existe.');
    if (target === folder) return makeId(account.address, folder, file.unique);
    const tdir = folderDir(account, target);
    await fsp.rename(file.path, path.join(tdir, file.isNew ? 'new' : 'cur', file.isNew ? file.unique : `${file.unique}:2,${file.flags}`));
    return makeId(account.address, target, file.unique);
}

async function quotaAdjust(account, bytes, count) {
    const file = path.join(account.dir, 'maildirsize');
    try {
        await fsp.access(file);
        await fsp.appendFile(file, `${bytes} ${count}\n`);
    } catch { /* no quota file: nothing to keep in step */ }
}

async function destroy(id) {
    const { account, file } = await fileForId(id);
    const st = await fsp.stat(file.path).catch(() => null);
    await fsp.unlink(file.path);
    headerCache.delete(file.unique);
    if (st) await quotaAdjust(account, -st.size, -1);
}

async function readRaw(id) {
    const { file } = await fileForId(id);
    const st = await fsp.stat(file.path);
    if (st.size > 60 * 1024 * 1024) throw new HttpError(413, 'Ese mensaje es demasiado grande para abrirlo aquí.');
    return fsp.readFile(file.path);
}

/*
 * Store a message (e.g. the copy of what was just sent) in a folder:
 * write to tmp/, then rename into cur/ — the Maildir delivery rule, so
 * no reader ever sees half a file.
 */
let seq = 0;
async function store(account, specialOrFolder, raw, flags = 'S') {
    const folder = await resolveFolder(account, specialOrFolder, { create: true });
    const dir = folderDir(account, folder);
    const now = Date.now();
    const host = os.hostname().replace(/[/:]/g, '_').slice(0, 60);
    const unique = `${Math.floor(now / 1000)}.M${(now % 1000) * 1000}P${process.pid}Q${++seq}.${host},S=${raw.length}`;
    const tmp = path.join(dir, 'tmp', unique);
    await fsp.writeFile(tmp, raw, { mode: 0o600, flag: 'wx' });
    await fsp.rename(tmp, path.join(dir, 'cur', `${unique}:2,${normFlags(flags)}`));
    await quotaAdjust(account, raw.length, 1);
    return makeId(account.address, folder, unique);
}

module.exports = {
    listAccounts, getAccount, listFolders, counts, list, setFlags, move, destroy, readRaw, store,
    parseId, fileForId, resolveFolder, makeId, SPECIAL, LOCAL_RE,
    _test: { parseName, normFlags, parseHeaderBlock, UNIQUE_RE, headerCache }
};
