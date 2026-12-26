'use strict';
/*
 * tools/renew-cert.js — HTTPS certificate for email.inerciahn.com
 *
 * This hosting plan has no AutoSSL, so this gets a free Let's Encrypt
 * certificate itself and installs it with cPanel's own API:
 *
 *   1. ACME http-01: the challenge file is written to DATA_DIR/acme/ and
 *      the running app serves it at /.well-known/acme-challenge/<token>.
 *   2. The issued certificate is installed with `uapi SSL install_ssl`.
 *
 * Run by a weekly cron job; it does nothing while the current certificate
 * has more than 30 days left (pass --force to renew anyway). Keys stay in
 * DATA_DIR (0600), outside the web root, and are never printed.
 *
 *   node tools/renew-cert.js [domain] [--force] [--staging]
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const acme = require('acme-client');
const config = require('../src/config');

const args = process.argv.slice(2);
const domain = args.find(a => !a.startsWith('--')) || new URL(config.publicOrigin).hostname;
const force = args.includes('--force');
const staging = args.includes('--staging');
const RENEW_DAYS = 30;

const dir = config.dataDir;
const acmeDir = path.join(dir, 'acme');
const certFile = path.join(dir, `cert-${domain}.pem`);

function daysLeft() {
    try {
        const cert = new crypto.X509Certificate(fs.readFileSync(certFile));
        return (Date.parse(cert.validTo) - Date.now()) / 86_400_000;
    } catch {
        return -1;
    }
}

function uapiInstall(cert, key, cabundle) {
    const kv = { domain, cert, key, cabundle };
    // uapi on the command line takes URI-encoded values.
    const argv = ['--output=json', 'SSL', 'install_ssl', ...Object.entries(kv).map(([k, v]) => `${k}=${encodeURIComponent(v)}`)];
    return new Promise((resolve, reject) => {
        execFile(config.uapiPath, argv, { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
            let out;
            try { out = JSON.parse(stdout); } catch { return reject(err || new Error('uapi gave no JSON')); }
            const r = out.result || out;
            if (!r.status) return reject(new Error(`install_ssl failed: ${(r.errors || []).join(' ')}`));
            resolve(r);
        });
    });
}

async function main() {
    fs.mkdirSync(acmeDir, { recursive: true, mode: 0o700 });
    const left = daysLeft();
    if (!force && left > RENEW_DAYS) {
        console.log(`[cert] ${domain}: ${Math.floor(left)} days left, nothing to do`);
        return;
    }

    const accountKeyFile = path.join(dir, `acme-account${staging ? '-staging' : ''}.key`);
    let accountKey;
    try {
        accountKey = fs.readFileSync(accountKeyFile);
    } catch {
        accountKey = await acme.crypto.createPrivateKey();
        fs.writeFileSync(accountKeyFile, accountKey, { mode: 0o600 });
    }
    const client = new acme.Client({
        directoryUrl: staging ? acme.directory.letsencrypt.staging : acme.directory.letsencrypt.production,
        accountKey
    });

    const [key, csr] = await acme.crypto.createCsr({ commonName: domain, altNames: [domain] });
    const fullchain = await client.auto({
        csr,
        termsOfServiceAgreed: true,
        challengePriority: ['http-01'],
        // The hosting server's own resolver cache can lag behind public DNS
        // (it kept answering with the old wildcard record), so the library's
        // local self-check fails with a 404. Let's Encrypt validates from
        // public DNS anyway; it is the check that counts.
        skipChallengeVerification: true,
        challengeCreateFn: async (authz, challenge, keyAuthorization) => {
            if (!/^[A-Za-z0-9_-]+$/.test(challenge.token)) throw new Error('unexpected token');
            fs.writeFileSync(path.join(acmeDir, challenge.token), keyAuthorization, { mode: 0o644 });
        },
        challengeRemoveFn: async (authz, challenge) => {
            fs.rmSync(path.join(acmeDir, challenge.token), { force: true });
        }
    });

    const certs = fullchain.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
    if (!certs.length) throw new Error('no certificate in the ACME answer');
    if (staging) {
        console.log(`[cert] staging certificate issued for ${domain} (not installed)`);
        return;
    }
    await uapiInstall(certs[0], key.toString(), certs.slice(1).join('\n'));
    fs.writeFileSync(certFile, fullchain, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, `key-${domain}.pem`), key, { mode: 0o600 });
    console.log(`[cert] installed a new certificate for ${domain}, valid until ${new crypto.X509Certificate(certs[0]).validTo}`);
}

main().catch((e) => {
    console.error(`[cert] ${domain}: ${e.message}`);
    process.exitCode = 1;
});
