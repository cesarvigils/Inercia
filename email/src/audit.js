'use strict';
/*
 * src/audit.js
 *
 * One JSON line per sensitive action (sign-in, send, delete, account
 * changes, refused access) in DATA_DIR/audit.log, outside the web root.
 * Rotated at 5 MB, one previous file kept. Message bodies and passwords
 * are never written here.
 */

const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');

const file = () => path.join(config.dataDir, 'audit.log');

function audit(event, req, user, details = {}) {
    try {
        fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
        const f = file();
        try {
            if (fs.statSync(f).size > 5 * 1024 * 1024) fs.renameSync(f, `${f}.1`);
        } catch { /* no file yet */ }
        const line = JSON.stringify({
            t: new Date().toISOString(),
            event,
            uid: user?.uid,
            email: user?.email,
            ip: req?.ip,
            ...details
        });
        fs.appendFileSync(f, line + '\n', { mode: 0o600 });
    } catch (e) {
        console.error('[correo] audit failed', e.message);
    }
}

function recent(limit = 200) {
    try {
        const lines = fs.readFileSync(file(), 'utf8').trim().split('\n');
        return lines.slice(-limit).reverse().map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch {
        return [];
    }
}

module.exports = { audit, recent };
