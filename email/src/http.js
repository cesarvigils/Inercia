'use strict';
/*
 * src/http.js
 *
 * Plain node:http helpers: errors, JSON in/out, security headers and a
 * small in-memory rate limiter. No framework, so there is very little
 * code between the network and the handlers to go wrong.
 */

class HttpError extends Error {
    constructor(status, message, code) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

/*
 * Headers on every response. The page itself only runs its own scripts
 * (the Firebase SDK is bundled locally, no CDN), can't be framed, and
 * only talks to itself and Google's sign-in endpoints.
 */
const PAGE_CSP = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    'upgrade-insecure-requests'
].join('; ');

function baseHeaders(res) {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', PAGE_CSP);
}

function json(res, status, data) {
    if (res.headersSent) return;
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(data ?? {}));
}

function readJson(req, limit) {
    return new Promise((resolve, reject) => {
        const type = req.headers['content-type'] || '';
        if (!/^application\/json\b/i.test(type)) return reject(new HttpError(415, 'Se esperaba JSON.'));
        const declared = Number(req.headers['content-length'] || 0);
        if (declared > limit) return reject(new HttpError(413, 'El mensaje es demasiado grande.'));
        const chunks = [];
        let size = 0;
        req.on('data', (c) => {
            size += c.length;
            if (size > limit) {
                reject(new HttpError(413, 'El mensaje es demasiado grande.'));
                req.destroy();
            } else {
                chunks.push(c);
            }
        });
        req.on('end', () => {
            try {
                const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
                if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
                resolve(v);
            } catch {
                reject(new HttpError(400, 'JSON no válido.'));
            }
        });
        req.on('error', reject);
    });
}

/*
 * Client address. Behind cPanel, Apache passes the request to Passenger,
 * which adds X-Forwarded-For; the connection itself is local. Only trust
 * the header when the socket is local, so a direct caller can't spoof it.
 */
function clientIp(req) {
    const remote = req.socket?.remoteAddress || '';
    const local = !remote || remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (local) {
        const xff = String(req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean);
        if (xff.length) return xff[xff.length - 1].slice(0, 64);
    }
    return remote || 'local';
}

/*
 * Fixed-window counters, in memory (one Node process per app on cPanel).
 * take(key, limit, windowMs, cost) -> true if allowed.
 */
class Limiter {
    constructor() {
        this.buckets = new Map();
        setInterval(() => this.sweep(), 60_000).unref();
    }
    take(key, limit, windowMs, cost = 1) {
        const now = Date.now();
        let b = this.buckets.get(key);
        if (!b || b.reset <= now) {
            b = { count: 0, reset: now + windowMs };
            this.buckets.set(key, b);
        }
        if (b.count + cost > limit) return false;
        b.count += cost;
        return true;
    }
    peek(key) {
        const b = this.buckets.get(key);
        return b && b.reset > Date.now() ? b.count : 0;
    }
    sweep() {
        const now = Date.now();
        for (const [k, b] of this.buckets) if (b.reset <= now) this.buckets.delete(k);
    }
}

function fail(res, error) {
    const status = error instanceof HttpError ? error.status : 500;
    if (status >= 500) console.error('[correo]', error);
    json(res, status, {
        error: status >= 500 && !(error instanceof HttpError) ? 'Error interno.' : error.message,
        code: error.code || undefined
    });
}

module.exports = { HttpError, baseHeaders, json, readJson, clientIp, Limiter, fail, PAGE_CSP };
