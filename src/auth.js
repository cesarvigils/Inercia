'use strict';
/*
 * src/auth.js
 *
 * Who is calling, and are they allowed in.
 *
 * 1. verifyIdToken(): checks a Firebase ID token the same way the Firebase
 *    Admin SDK does (RS256 signature against Google's published securetoken
 *    certificates, issuer, audience, expiry, subject), using only node:crypto,
 *    so this server needs no service-account key at all.
 *
 * 2. adminRole(): reads adminUsers/{uid} from Firestore over its REST API
 *    *with the caller's own ID token*. firestore.rules lets a signed-in user
 *    read only their own adminUsers doc, so this needs no privileged
 *    credentials either, and nobody can ask about someone else's doc.
 *
 * requireAdmin() combines both and is called on every /api request.
 */

const crypto = require('node:crypto');
const config = require('./config');
const { HttpError } = require('./http');

const CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const CLOCK_SKEW_S = 300;

let certCache = { keys: new Map(), expires: 0 };
let certFetch = null;

async function fetchCerts() {
    const res = await fetch(CERTS_URL, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new HttpError(503, 'No se pudo verificar la sesión (certificados).');
    const body = await res.json();
    const keys = new Map();
    for (const [kid, pem] of Object.entries(body)) {
        keys.set(kid, new crypto.X509Certificate(pem).publicKey);
    }
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') || '')?.[1] || 3600);
    certCache = { keys, expires: Date.now() + Math.min(maxAge, 6 * 3600) * 1000 };
    return certCache;
}

async function publicKeyFor(kid) {
    if (Date.now() >= certCache.expires || !certCache.keys.has(kid)) {
        certFetch ??= fetchCerts().finally(() => { certFetch = null; });
        await certFetch;
    }
    return certCache.keys.get(kid) || null;
}

function b64urlJson(part) {
    return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

const unauthorized = (msg = 'Sesión no válida.') => new HttpError(401, msg);

async function verifyIdToken(token) {
    if (typeof token !== 'string' || token.length > 4096) throw unauthorized();
    const parts = token.split('.');
    if (parts.length !== 3) throw unauthorized();

    let header, payload;
    try {
        header = b64urlJson(parts[0]);
        payload = b64urlJson(parts[1]);
    } catch {
        throw unauthorized();
    }
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw unauthorized();

    const key = await publicKeyFor(header.kid);
    if (!key) throw unauthorized();
    const ok = crypto.verify(
        'RSA-SHA256',
        Buffer.from(`${parts[0]}.${parts[1]}`),
        key,
        Buffer.from(parts[2], 'base64url')
    );
    if (!ok) throw unauthorized();

    const now = Math.floor(Date.now() / 1000);
    const pid = config.firebaseProjectId;
    if (payload.aud !== pid) throw unauthorized();
    if (payload.iss !== `https://securetoken.google.com/${pid}`) throw unauthorized();
    if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) throw unauthorized();
    if (typeof payload.exp !== 'number' || payload.exp <= now) throw unauthorized('La sesión venció.');
    if (typeof payload.iat !== 'number' || payload.iat > now + CLOCK_SKEW_S) throw unauthorized();
    if (typeof payload.auth_time !== 'number' || payload.auth_time > now + CLOCK_SKEW_S) throw unauthorized();
    if (now - payload.auth_time > config.maxSessionHours * 3600) {
        throw new HttpError(401, 'Por seguridad, volvé a iniciar sesión.', 'reauth');
    }
    return { uid: payload.sub, email: payload.email || '', emailVerified: payload.email_verified === true };
}

/* ---------------- admin role (cached briefly) ---------------- */

const roleCache = new Map(); // uid -> { role, expires }
const ROLE_TTL_MS = 60_000;
const DENY_TTL_MS = 15_000;

async function fetchRole(uid, idToken) {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(config.firebaseProjectId)}` +
        `/databases/(default)/documents/adminUsers/${encodeURIComponent(uid)}`;
    const res = await fetch(url, {
        headers: { Authorization: `Bearer ${idToken}` },
        signal: AbortSignal.timeout(10_000)
    });
    if (res.status === 404 || res.status === 403) return null;
    if (!res.ok) throw new HttpError(503, 'No se pudo comprobar el acceso. Probá de nuevo.');
    const doc = await res.json();
    const f = doc.fields || {};
    if (f.enabled?.booleanValue !== true) return null;
    return f.role?.stringValue ?? 'admin';
}

async function adminRole(uid, idToken) {
    const hit = roleCache.get(uid);
    if (hit && hit.expires > Date.now()) return hit.role;
    const role = await fetchRole(uid, idToken);
    roleCache.set(uid, { role, expires: Date.now() + (role ? ROLE_TTL_MS : DENY_TTL_MS) });
    if (roleCache.size > 500) roleCache.delete(roleCache.keys().next().value);
    return role;
}

async function requireAdmin(req) {
    const m = /^Bearer ([A-Za-z0-9._-]+)$/.exec(req.headers.authorization || '');
    if (!m) throw unauthorized('Iniciá sesión.');
    const user = await verifyIdToken(m[1]);
    const role = await adminRole(user.uid, m[1]);
    if (!role || !config.allowedRoles.includes(role)) {
        throw new HttpError(403, 'Tu cuenta no tiene acceso al correo.', 'not_admin');
    }
    return { ...user, role };
}

module.exports = { verifyIdToken, requireAdmin, _test: { roleCache, certCache: () => certCache, setCerts: (c) => { certCache = c; } } };
