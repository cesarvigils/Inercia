# Correo · Simuladores Inercia (email.inerciahn.com)

One page to read and send mail for **every** `@inerciahn.com` account:
a unified inbox, each account's own folders, search, star, spam, trash,
reply / reply-all / forward with attachments, plus managing the mail
accounts themselves (create, password, quota, delete) and an audit log.

It looks like the admin panel (same colors, Kenyan Coffee display type,
square cards, orange accent) and only lets in the same people: a Firebase
user whose `adminUsers/{uid}` document has `enabled: true` and role
`admin` (or no role, which the panel also treats as admin). Workers are
refused.

This branch (`emailsys`) holds only this app. The site is on `main` and the
panel on `admin`; don't merge this branch into them. Vercel doesn't build it
(`vercel.json`): it runs on the Namecheap hosting account as a cPanel
Node.js app.

## How it works

```
browser ──HTTPS──> Apache ──> Passenger ──> app.js (runs as the cPanel user)
                                              │
                ~/mail/<domain>/<user>/ ◄─────┤  reads/changes the mailboxes (Maildir++)
                /usr/sbin/sendmail (Exim) ◄───┤  sends; Exim signs DKIM, SPF passes
                uapi (cPanel API) ◄───────────┘  CUENTAS view
```

* **No mailbox passwords stored.** The app runs as the cPanel user, who
  owns every mailbox on disk, so it reads the Maildir folders Dovecot
  keeps under `~/mail` directly. Marking read, starring and moving are
  file renames, which Dovecot is designed to pick up, so phones, Outlook
  and Roundcube stay in sync.
* **Sending** goes through the server's own Exim, the same path as
  Roundcube. Mail leaves from the hosting IP that inerciahn.com's SPF
  lists and gets the DKIM signature, so Gmail accepts it. A copy goes to
  the account's Sent folder.
* **No service-account key on the server.** Firebase ID tokens are
  verified with Google's public certificates (`src/auth.js`). The admin
  check reads `adminUsers/{uid}` through Firestore's REST API *with the
  user's own token*, which `firestore.rules` (on `main`) allows only for their own doc.

## Security

| Threat | What stops it |
|---|---|
| Someone who isn't an admin | Every `/api` call verifies the Firebase token (signature, issuer, audience, expiry) and the `adminUsers` role on the server. Sessions older than 12 h must sign in again; the page signs out after 30 min idle. |
| Malicious email HTML (XSS, phishing scripts) | Three layers: `sanitize-html` strips scripts, handlers, forms, iframes and `javascript:` links; the cleaned page is served from `/render/<signed 10-min token>` with `default-src 'none'`, no scripts and CSP `sandbox`; the `<iframe>` is sandboxed too (no scripts, no same-origin). |
| Tracking pixels | Remote images are blocked by default; "MOSTRAR IMÁGENES" loads them for one message. |
| Dangerous attachments | Always downloaded (`application/octet-stream`, `Content-Disposition: attachment`), never opened in this origin. |
| CSRF | No cookies: the token goes in `Authorization`. State-changing requests also must come from `https://email.inerciahn.com` (`Origin` / `Sec-Fetch-Site`). |
| Path traversal via message ids | Ids are checked against the accounts and folders that exist on disk, and file names against a strict pattern, before any path is built. |
| Header / sendmail-argument injection | Line breaks are removed from header fields; every recipient must parse as a real address and can't start with `-`; From must be one of the domain's own accounts. |
| Spam / abuse if an admin account is stolen | 60 sends and 300 recipients per hour per user, 50 recipients per message, 20 MB of attachments. |
| Brute force | Firebase rate-limits sign-ins; the server slows down repeated refused calls per IP. |
| Clickjacking, sniffing, leaks | `frame-ancestors 'none'`, HSTS, `nosniff`, `Referrer-Policy: no-referrer`, COOP/CORP, `X-Robots-Tag: noindex`; the page loads no third-party script (the Firebase SDK is bundled in `public/vendor/`). |
| "Who did what" | `~/.inercia-correo/audit.log` (sign-ins, sends, deletes, account changes, refused access), visible in ACTIVIDAD. |

## Deploy (cPanel)

1. **Subdomain:** `email.inerciahn.com` in cPanel → Domains.
2. **DNS (Vercel):** inerciahn.com's DNS is on Vercel, where a wildcard
   sends every subdomain to Vercel. Add an `A` record `email` → the
   hosting account's web IP (cPanel → General Information → Shared IP).
   This plan has no AutoSSL, so the app gets its own free Let's Encrypt
   certificate: `tools/renew-cert.js` answers the http-01 check through
   the app (`/.well-known/acme-challenge/`) and installs the certificate
   with cPanel's API. A weekly cron job runs it; it renews when fewer than
   30 days are left:
   `nodevenv/apps/correo/24/bin/node apps/correo/tools/renew-cert.js email.inerciahn.com`
   (installed as "correo-cert-renew", Mondays 04:17 UTC). Run it once by
   hand with `--staging --force` to test, then with `--force` for the first
   real certificate. The library's own pre-check of the challenge is off:
   the hosting server's resolver cache kept the old wildcard answer for a
   while, so the server could not reach itself; Let's Encrypt checks from
   public DNS, which is what counts.
3. **Node.js app:** cPanel → Setup Node.js App → Create:
   Node.js 22+, mode Production, application root e.g. `apps/correo`,
   URL `email.inerciahn.com`, startup file `app.js`.
4. **Code:** copy this branch's files into the application root, then *Run
   NPM Install* and *Restart*.
5. **HTTPS redirect:** add this to the subdomain's `.htaccess`, above
   cPanel's Passenger block (the challenge path stays on plain HTTP):

   ```apache
   <IfModule mod_rewrite.c>
   RewriteEngine On
   RewriteCond %{HTTPS} !=on
   RewriteCond %{REQUEST_URI} !^/\.well-known/acme-challenge/
   RewriteRule ^(.*)$ https://email.inerciahn.com/$1 [R=301,L]
   </IfModule>
   ```
6. **Firebase:** if the web API key has HTTP-referrer restrictions
   (Google Cloud → APIs & Services → Credentials), add
   `https://email.inerciahn.com/*`.

Optional environment variables (Setup Node.js App → Environment variables):
`FROM_NAME` (default "Simuladores Inercia"), `SENDS_PER_HOUR`,
`RECIPIENTS_PER_HOUR`, `MAX_SESSION_HOURS`, `ALLOWED_ROLES`
(default `admin`), `PUBLIC_ORIGIN`. See `src/config.js`.

## Develop

```bash
npm install
npm test              # end-to-end tests on a fake mail home
npm run build:vendor  # after changing the Firebase version
```

`npm test` builds a fake cPanel home (Maildir mailboxes, a recording
sendmail) and signs test Firebase tokens, so the real token check,
mailbox code and security rules all run.
