'use strict';
/*
 * End-to-end tests against a fake cPanel home: Maildir mailboxes on disk,
 * a fake sendmail that records what it receives, and Firebase ID tokens
 * signed with a test key that the real verifier is pointed at.
 * Run: npm test (from email/)
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'correo-'));
const mailRoot = path.join(home, 'mail');
const outDir = path.join(home, 'sent-out');
fs.mkdirSync(outDir);

process.env.MAIL_ROOT = mailRoot;
process.env.ETC_ROOT = path.join(home, 'etc');
process.env.DATA_DIR = path.join(home, 'data');
process.env.UAPI_PATH = path.join(home, 'no-uapi');
process.env.CORREO_NO_LISTEN = '1';
process.env.PUBLIC_ORIGIN = 'https://email.inerciahn.com';

const sendmail = path.join(home, 'sendmail');
fs.writeFileSync(sendmail, `#!/bin/sh\nn=$(date +%s%N)\necho "$@" > "${outDir}/$n.args"\ncat > "${outDir}/$n.eml"\n`, { mode: 0o755 });
process.env.SENDMAIL_PATH = sendmail;

function mailbox(local, folders = ['Sent', 'Trash', 'Junk', 'Drafts']) {
    const dir = path.join(mailRoot, 'inerciahn.com', local);
    for (const f of ['', ...folders.map(x => `.${x}`)]) for (const s of ['cur', 'new', 'tmp']) fs.mkdirSync(path.join(dir, f, s), { recursive: true });
    fs.writeFileSync(path.join(dir, 'maildirsize'), '1048576S,1000C\n0 0\n');
    return dir;
}
function deliver(dir, name, raw, sub = 'new') {
    fs.writeFileSync(path.join(dir, sub, name), raw.replace(/\n/g, '\r\n'));
}

const rig7 = mailbox('rig7', ['Sent', 'Trash', 'Junk', 'spam', 'Drafts']);
const info = mailbox('info');
fs.mkdirSync(path.join(home, 'etc', 'inerciahn.com'), { recursive: true });
fs.writeFileSync(path.join(home, 'etc', 'inerciahn.com', 'passwd'), 'rig7:x:1:1::/home/x:/bin/false\ninfo:x:1:1::/home/x:/bin/false\n');

deliver(rig7, '1700000001.M1P1.host,S=400', [
    'From: "Ana López" <ana@example.com>',
    'To: rig7@inerciahn.com',
    'Subject: =?UTF-8?B?UmVzZXJ2YSBkZWwgc8OhYmFkbw==?=',
    'Date: Tue, 14 Nov 2023 10:00:00 +0000',
    'Message-ID: <abc@example.com>',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=utf-8',
    '',
    '<p onclick="steal()">Hola <b>equipo</b></p><script>alert(1)</script><img src="https://tracker.example/p.gif"><a href="javascript:alert(1)">x</a>'
].join('\n'));

deliver(info, '1700000500.M2P2.host,S=300', [
    'From: Pedro <pedro@example.org>',
    'To: info@inerciahn.com',
    'Subject: Consulta',
    'Date: Tue, 14 Nov 2023 12:00:00 +0000',
    'Message-ID: <def@example.org>',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b1"',
    '',
    '--b1',
    'Content-Type: text/plain; charset=utf-8',
    '',
    '¿Tienen horario el domingo?',
    '--b1',
    'Content-Type: application/pdf; name="horario.pdf"',
    'Content-Disposition: attachment; filename="horario.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('%PDF-1.4 test').toString('base64'),
    '--b1--'
].join('\n'), 'cur');

/* ---- auth: point the real verifier at a test key ---- */
const auth = require('../src/auth');
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
auth._test.setCerts({ keys: new Map([['test-kid', publicKey]]), expires: Date.now() + 3600_000 });
auth._test.roleCache.set('admin1', { role: 'admin', expires: Date.now() + 3600_000 });
auth._test.roleCache.set('worker1', { role: 'worker', expires: Date.now() + 3600_000 });
auth._test.roleCache.set('nobody', { role: null, expires: Date.now() + 3600_000 });

function token(sub, over = {}, key = privateKey) {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'test-kid', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
        iss: 'https://securetoken.google.com/inerciaapp-e0cc4', aud: 'inerciaapp-e0cc4',
        sub, iat: now - 10, exp: now + 3600, auth_time: now - 60, email: `${sub}@example.com`, ...over
    })).toString('base64url');
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), key).toString('base64url');
    return `${header}.${payload}.${sig}`;
}

const { server } = require('../app');
let base;
test.before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
test.after(() => { server.close(); fs.rmSync(home, { recursive: true, force: true }); });

const ADMIN = token('admin1');
async function call(p, { method = 'GET', body, tok = ADMIN, headers = {} } = {}) {
    const res = await fetch(base + p, {
        method,
        headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined
    });
    const type = res.headers.get('content-type') || '';
    return { res, data: type.includes('json') ? await res.json() : await res.text() };
}

/* ---------------- access ---------------- */

test('no token, bad signature, expired, worker and non-admin are refused', async () => {
    assert.equal((await call('/api/session', { tok: null })).res.status, 401);
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    assert.equal((await call('/api/session', { tok: token('admin1', {}, other) })).res.status, 401);
    assert.equal((await call('/api/session', { tok: token('admin1', { exp: Math.floor(Date.now() / 1000) - 5 }) })).res.status, 401);
    assert.equal((await call('/api/session', { tok: token('admin1', { aud: 'other-project' }) })).res.status, 401);
    const old = await call('/api/session', { tok: token('admin1', { auth_time: Math.floor(Date.now() / 1000) - 13 * 3600 }) });
    assert.equal(old.res.status, 401);
    assert.equal(old.data.code, 'reauth');
    assert.equal((await call('/api/session', { tok: token('worker1') })).res.status, 403);
    assert.equal((await call('/api/session', { tok: token('nobody') })).res.status, 403);
    const alg = token('admin1').split('.');
    alg[0] = Buffer.from(JSON.stringify({ alg: 'none', kid: 'test-kid' })).toString('base64url');
    assert.equal((await call('/api/session', { tok: `${alg[0]}.${alg[1]}.` })).res.status, 401);
});

test('session lists every account', async () => {
    const { res, data } = await call('/api/session');
    assert.equal(res.status, 200);
    assert.deepEqual(data.accounts.map(a => a.address), ['info@inerciahn.com', 'rig7@inerciahn.com']);
    assert.equal(data.features.manageAccounts, false);
});

test('security headers on page and API', async () => {
    const page = await fetch(base + '/');
    assert.equal(page.status, 200);
    const csp = page.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.match(page.headers.get('strict-transport-security'), /max-age=/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await fetch(base + '/vendor/../src/auth.js')).status, 404);
    assert.equal((await fetch(base + '/src/config.js')).status, 404);
    assert.equal((await fetch(base + '/package.json')).status, 404);
});

/* ---------------- reading ---------------- */

let ana, pedro;
test('unified inbox merges accounts, newest first, decodes subjects', async () => {
    const { data } = await call('/api/messages?account=all&folder=INBOX');
    assert.equal(data.total, 2);
    assert.equal(data.unread, 2);
    [pedro, ana] = data.items;
    assert.equal(pedro.account, 'info@inerciahn.com');
    assert.equal(ana.subject, 'Reserva del sábado');
    assert.equal(ana.from.name, 'Ana López');
    assert.equal(ana.seen, false);
    assert.equal(pedro.hasAttachments, true);
    assert.match(pedro.snippet, /domingo/);
});

test('unified SPAM covers both .Junk and cPanel .spam; folders are told apart', async () => {
    deliver(rig7, '1700000002.M9P1.host,S=100', 'From: x@spam.example\nSubject: Ganaste\nDate: Tue, 14 Nov 2023 09:00:00 +0000\n\nhola', 'new');
    fs.renameSync(path.join(rig7, 'new', '1700000002.M9P1.host,S=100'), path.join(rig7, '.spam', 'new', '1700000002.M9P1.host,S=100'));
    deliver(rig7, '1700000003.M9P1.host,S=100', 'From: y@spam.example\nSubject: Oferta\nDate: Tue, 14 Nov 2023 09:30:00 +0000\n\nhola', 'new');
    fs.renameSync(path.join(rig7, 'new', '1700000003.M9P1.host,S=100'), path.join(rig7, '.Junk', 'new', '1700000003.M9P1.host,S=100'));
    const { data } = await call('/api/messages?account=all&folder=Junk');
    assert.equal(data.total, 2);
    const { data: f } = await call('/api/folders');
    const names = f.accounts.find(a => a.account === 'rig7@inerciahn.com').folders.map(x => x.name);
    assert.ok(names.includes('SPAM') && names.includes('NO DESEADO'), names.join(','));
});

test('search and filters', async () => {
    assert.equal((await call('/api/messages?account=all&folder=INBOX&q=sabado')).data.total, 1);
    assert.equal((await call('/api/messages?account=all&folder=INBOX&q=pedro')).data.total, 1);
    assert.equal((await call('/api/messages?account=all&folder=INBOX&filter=unread')).data.total, 2);
    assert.equal((await call('/api/messages?account=all&folder=INBOX&filter=attachments')).data.total, 1);
    assert.equal((await call('/api/messages?account=rig7@inerciahn.com&folder=INBOX')).data.total, 1);
});

test('opening a message marks it read and the render page is clean and locked down', async () => {
    const { data: m } = await call(`/api/message?id=${encodeURIComponent(ana.id)}`);
    assert.equal(m.subject, 'Reserva del sábado');
    assert.equal(m.remoteImages, true);
    const cur = fs.readdirSync(path.join(rig7, 'cur'));
    assert.equal(cur.length, 1);
    assert.match(cur[0], /:2,S$/);
    assert.equal(fs.readdirSync(path.join(rig7, 'new')).length, 0);

    const r = await fetch(base + m.render);
    const html = await r.text();
    assert.equal(r.status, 200);
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /onclick/i);
    assert.doesNotMatch(html, /javascript:/i);
    assert.match(html, /<b>equipo<\/b>/);
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /sandbox/);
    assert.match(csp, /img-src data:(;|$)/);
    const withImages = await fetch(`${base}${m.render}?images=1`);
    assert.match(withImages.headers.get('content-security-policy'), /img-src data: https:/);

    // tampered / foreign render tokens
    assert.equal((await fetch(base + m.render.slice(0, -2) + 'xx')).status, 403);
    assert.equal((await fetch(base + '/render/abc.def')).status, 403);
});

test('attachments download as attachments, never inline', async () => {
    const { data: m } = await call(`/api/message?id=${encodeURIComponent(pedro.id)}`);
    assert.equal(m.attachments.length, 1);
    assert.equal(m.attachments[0].filename, 'horario.pdf');
    const r = await fetch(`${base}/api/attachment?id=${encodeURIComponent(pedro.id)}&index=0`, { headers: { Authorization: `Bearer ${ADMIN}` } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /^attachment;/);
    assert.equal(r.headers.get('content-type'), 'application/octet-stream');
    assert.equal(await r.text(), '%PDF-1.4 test');
    assert.equal((await fetch(`${base}/api/attachment?id=${encodeURIComponent(pedro.id)}&index=0`)).status, 401);
});

test('forged ids cannot escape a mailbox', async () => {
    const forge = (s) => Buffer.from(s).toString('base64url');
    for (const id of [
        forge('rig7@inerciahn.com\nINBOX\n../../etc/passwd'),
        forge('rig7@inerciahn.com\n../../..\nx'),
        forge('root@inerciahn.com\nINBOX\nx'),
        forge('rig7@inerciahn.com\nINBOX\n/etc/passwd'),
        'not base64!!'
    ]) {
        const { res } = await call(`/api/message?id=${encodeURIComponent(id)}`);
        assert.ok([400, 404].includes(res.status), `${id} -> ${res.status}`);
    }
    assert.equal((await call('/api/messages?account=all&folder=../../x')).res.status, 400);
});

/* ---------------- changing ---------------- */

test('flag, move to trash, then delete for good (quota kept in step)', async () => {
    let r = await call('/api/actions', { method: 'POST', body: { action: 'flag', ids: [pedro.id] } });
    assert.ok(r.data.results[0].ok);
    assert.match(fs.readdirSync(path.join(info, 'cur'))[0], /:2,FS$/);

    r = await call('/api/actions', { method: 'POST', body: { action: 'delete', ids: [pedro.id] } });
    const trashId = r.data.results[0].newId;
    assert.ok(trashId);
    assert.equal(fs.readdirSync(path.join(info, 'cur')).length, 0);
    assert.equal(fs.readdirSync(path.join(info, '.Trash', 'cur')).length, 1);

    r = await call('/api/actions', { method: 'POST', body: { action: 'delete', ids: [trashId] } });
    assert.ok(r.data.results[0].ok);
    assert.equal(fs.readdirSync(path.join(info, '.Trash', 'cur')).length, 0);
    assert.match(fs.readFileSync(path.join(info, 'maildirsize'), 'utf8'), /\n-\d+ -1\n$/);
});

test('cross-site POSTs are refused', async () => {
    const { res } = await call('/api/actions', { method: 'POST', body: { action: 'seen', ids: [ana.id] }, headers: { Origin: 'https://evil.example' } });
    assert.equal(res.status, 403);
    const r2 = await call('/api/actions', { method: 'POST', body: { action: 'seen', ids: [ana.id] }, headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(r2.res.status, 403);
});

/* ---------------- sending ---------------- */

test('send: goes to sendmail with the right envelope, copy lands in Sent with Bcc', async () => {
    const { res, data } = await call('/api/send', {
        method: 'POST',
        body: {
            from: 'rig7@inerciahn.com', to: 'Ana <ana@example.com>', bcc: 'jefe@example.com',
            subject: 'Re: Reserva\r\nBcc: victim@example.com', text: 'Confirmado.\nhttps://inerciahn.com/reservas',
            replyTo: ana.id,
            attachments: [{ filename: '../../x.txt', contentType: 'text/plain', data: Buffer.from('hola').toString('base64') }]
        }
    });
    assert.equal(res.status, 200, JSON.stringify(data));
    const args = fs.readdirSync(outDir).filter(f => f.endsWith('.args'));
    assert.equal(args.length, 1);
    const argv = fs.readFileSync(path.join(outDir, args[0]), 'utf8').trim();
    assert.equal(argv, '-i -f rig7@inerciahn.com ana@example.com jefe@example.com');
    const raw = fs.readFileSync(path.join(outDir, args[0].replace('.args', '.eml')), 'utf8');
    assert.doesNotMatch(raw, /^Bcc:/mi, 'Bcc must not be in the sent message');
    assert.match(raw, /^Subject: Re: Reserva Bcc: victim@example\.com$/m, 'no header injection');
    assert.match(raw, /^In-Reply-To: <abc@example\.com>/m);
    assert.match(raw, /filename=x\.txt$/m, "path stripped from attachment name");

    const sent = fs.readdirSync(path.join(rig7, '.Sent', 'cur'));
    assert.equal(sent.length, 1);
    assert.match(sent[0], /:2,S$/);
    assert.match(fs.readFileSync(path.join(rig7, '.Sent', 'cur', sent[0]), 'utf8'), /^Bcc: jefe@example\.com/m);
    assert.match(fs.readdirSync(path.join(rig7, 'cur'))[0], /:2,RS$/, 'original marked answered');
});

test('send: refuses foreign From, option-like and bad addresses, too many recipients', async () => {
    const bad = async (body) => (await call('/api/send', { method: 'POST', body: { from: 'rig7@inerciahn.com', subject: 's', text: 't', ...body } })).res.status;
    assert.equal(await bad({ from: 'ceo@bank.com', to: 'a@example.com' }), 404);
    assert.equal(await bad({ to: '-oQ/tmp/x@example.com' }), 400);
    assert.equal(await bad({ to: 'not-an-address' }), 400);
    assert.equal(await bad({ to: '' }), 400);
    assert.equal(await bad({ to: Array.from({ length: 60 }, (_, i) => `u${i}@example.com`).join(',') }), 400);
    assert.equal(await bad({ to: 'a@example.com', attachments: [{ filename: 'x', data: '!!!notbase64' }] }), 400);
});

test('render links expire and are bound to a signature', async () => {
    const message = require('../src/message');
    const t = message.renderToken('x', 'admin1');
    assert.deepEqual(message.verifyRenderToken(t).m, 'x');
    const [body] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ m: 'x', u: 'a', e: Date.now() + 1e9 })).toString('base64url');
    assert.throws(() => message.verifyRenderToken(`${forged}.${t.split('.')[1]}`));
    assert.throws(() => message.verifyRenderToken(`${body}.`));
});

test('ACME challenge files are served, nothing else under .well-known', async () => {
    const dir = path.join(process.env.DATA_DIR, 'acme');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'tok_ABCDEFGHIJ123'), 'tok_ABCDEFGHIJ123.thumb');
    const ok = await fetch(`${base}/.well-known/acme-challenge/tok_ABCDEFGHIJ123`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'tok_ABCDEFGHIJ123.thumb');
    assert.equal((await fetch(`${base}/.well-known/acme-challenge/..%2F..%2Frender.key`)).status, 404);
    assert.equal((await fetch(`${base}/.well-known/acme-challenge/missingtoken123`)).status, 404);
});
