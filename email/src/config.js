'use strict';
/*
 * src/config.js
 *
 * Every setting the mail app reads, in one place. All of them have safe
 * defaults for the Namecheap/cPanel account this app runs on; each can be
 * overridden with an environment variable on the Node.js app in cPanel.
 *
 * Nothing here is secret: the Firebase project id and the public origin
 * are already public. The one real secret (the key that signs the short
 * lived links the message viewer loads) is generated on first start and
 * kept in DATA_DIR with 0600 permissions, never in the repository.
 */

const os = require('node:os');
const path = require('node:path');

const home = os.homedir();

module.exports = Object.freeze({
    // Firebase project that owns the admin accounts (same as the admin panel).
    firebaseProjectId: process.env.FIREBASE_PROJECT_ID || 'inerciaapp-e0cc4',

    // Only users whose adminUsers/{uid} doc has enabled: true and role
    // 'admin' (or no role, which the panel also treats as admin) get in.
    allowedRoles: (process.env.ALLOWED_ROLES || 'admin').split(',').map(s => s.trim()).filter(Boolean),

    // The page's own origin. Requests that change something must come from it.
    publicOrigin: process.env.PUBLIC_ORIGIN || 'https://email.inerciahn.com',

    // cPanel keeps every mailbox of every domain under ~/mail/<domain>/<user>
    // in Maildir++ format (cur/new/tmp, subfolders as .Name).
    mailRoot: process.env.MAIL_ROOT || path.join(home, 'mail'),

    // cPanel's list of mail accounts per domain: ~/etc/<domain>/passwd.
    etcRoot: process.env.ETC_ROOT || path.join(home, 'etc'),

    // App state: signing key, audit log. Outside the web root.
    dataDir: process.env.DATA_DIR || path.join(home, '.inercia-correo'),

    // Exim's sendmail: mail sent this way leaves from the hosting server,
    // so it passes SPF and gets the domain's DKIM signature.
    sendmailPath: process.env.SENDMAIL_PATH || '/usr/sbin/sendmail',

    // cPanel's command-line API, used for the CUENTAS view (create,
    // delete, change password, quota). The view hides itself if missing.
    uapiPath: process.env.UAPI_PATH || 'uapi',

    // Name shown next to the address on outgoing mail.
    fromName: process.env.FROM_NAME || 'Simuladores Inercia',

    // A signed-in session older than this has to sign in again.
    maxSessionHours: Number(process.env.MAX_SESSION_HOURS || 12),

    // Limits.
    maxJsonBytes: 30 * 1024 * 1024,        // compose payload incl. base64 attachments
    maxAttachmentBytes: 20 * 1024 * 1024,  // decoded, per message
    maxAttachments: 10,
    maxRecipients: 50,
    sendsPerHour: Number(process.env.SENDS_PER_HOUR || 60),
    recipientsPerHour: Number(process.env.RECIPIENTS_PER_HOUR || 300),

    // Port: Passenger (cPanel's Node.js runner) passes its own; 3000 locally.
    port: Number(process.env.PORT || 3000)
});
