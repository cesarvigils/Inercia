'use strict';
/*
 * src/accounts.js
 *
 * The CUENTAS view: list, create, delete and change the password of the
 * domain's mail accounts through cPanel's own command-line API (uapi),
 * which this app can run because it runs as the cPanel user. If uapi
 * isn't available, the view says so and stays read-only.
 *
 * Arguments go to uapi as separate argv entries (execFile, no shell), the
 * account name is checked against a strict pattern, and the domain must be
 * one this cPanel account already has mail for.
 */

const { execFile } = require('node:child_process');
const config = require('./config');
const { HttpError } = require('./http');
const maildir = require('./maildir');

function uapi(module, func, args = {}) {
    const argv = ['--output=json', module, func, ...Object.entries(args).map(([k, v]) => `${k}=${v}`)];
    return new Promise((resolve, reject) => {
        execFile(config.uapiPath, argv, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
            if (err && !stdout) return reject(new HttpError(503, 'cPanel no respondió.'));
            let out;
            try { out = JSON.parse(stdout); } catch { return reject(new HttpError(502, 'Respuesta de cPanel no válida.')); }
            const r = out.result || out;
            if (!r.status) {
                const msg = (r.errors || []).join(' ').slice(0, 300) || 'cPanel rechazó la operación.';
                return reject(new HttpError(400, msg));
            }
            resolve(r.data);
        });
    });
}

let available = null;
async function isAvailable() {
    if (available !== null) return available;
    try {
        await uapi('Email', 'list_pops', {});
        available = true;
    } catch {
        available = false;
    }
    return available;
}

async function domains() {
    const set = new Set((await maildir.listAccounts({ fresh: true })).map(a => a.domain));
    try {
        const d = await uapi('DomainInfo', 'list_domains');
        for (const x of [d.main_domain, ...(d.addon_domains || []), ...(d.parked_domains || [])]) if (x) set.add(String(x).toLowerCase());
    } catch { /* fall back to domains that already have mail */ }
    return [...set].sort();
}

async function list() {
    const data = await uapi('Email', 'list_pops_with_disk', {});
    return (data || [])
        .filter(a => a.email && a.email.includes('@'))
        .map(a => ({
            address: String(a.email).toLowerCase(),
            usedMB: Number(a.diskused || a._diskused / 1048576 || 0),
            quotaMB: a.diskquota === 'unlimited' || a.diskquota === '0' ? null : Number(a.diskquota),
            suspendedLogin: a.suspended_login === 1 || a.suspended_login === '1',
            suspendedIncoming: a.suspended_incoming === 1 || a.suspended_incoming === '1'
        }))
        .sort((a, b) => a.address.localeCompare(b.address));
}

function checkLocal(local) {
    const l = String(local || '').trim().toLowerCase();
    if (!maildir.LOCAL_RE.test(l)) throw new HttpError(400, 'Nombre de cuenta no válido (letras, números, punto, guion).');
    return l;
}

function checkPassword(pw) {
    if (typeof pw !== 'string' || pw.length < 12 || pw.length > 128) throw new HttpError(400, 'La contraseña debe tener entre 12 y 128 caracteres.');
    if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/[0-9]/.test(pw)) throw new HttpError(400, 'Usá mayúsculas, minúsculas y números en la contraseña.');
    if (/[\r\n\u0000]/.test(pw)) throw new HttpError(400, 'La contraseña tiene caracteres no permitidos.');
    return pw;
}

async function splitAddress(address) {
    const [local, domain, extra] = String(address || '').toLowerCase().split('@');
    if (extra !== undefined || !domain) throw new HttpError(400, 'Dirección no válida.');
    if (!(await domains()).includes(domain)) throw new HttpError(400, 'Ese dominio no es de esta cuenta de hosting.');
    return { local: checkLocal(local), domain };
}

async function create({ local, domain, password, quotaMB }) {
    const { local: l, domain: d } = await splitAddress(`${local}@${domain}`);
    const quota = quotaMB == null || quotaMB === '' ? 1024 : Math.max(0, Math.min(102400, Math.floor(Number(quotaMB) || 0)));
    await uapi('Email', 'add_pop', { email: l, domain: d, password: checkPassword(password), quota: String(quota) });
    await maildir.listAccounts({ fresh: true });
    return { address: `${l}@${d}` };
}

async function setPassword({ address, password }) {
    const { local, domain } = await splitAddress(address);
    await uapi('Email', 'passwd_pop', { email: local, domain, password: checkPassword(password) });
    return { address: `${local}@${domain}` };
}

async function setQuota({ address, quotaMB }) {
    const { local, domain } = await splitAddress(address);
    const quota = Math.max(0, Math.min(102400, Math.floor(Number(quotaMB) || 0)));
    await uapi('Email', 'edit_pop_quota', { email: local, domain, quota: String(quota) });
    return { address: `${local}@${domain}`, quotaMB: quota || null };
}

async function remove({ address }) {
    const { local, domain } = await splitAddress(address);
    await uapi('Email', 'delete_pop', { email: local, domain });
    await maildir.listAccounts({ fresh: true });
    return { address: `${local}@${domain}` };
}

module.exports = { isAvailable, list, create, setPassword, setQuota, remove, domains };
