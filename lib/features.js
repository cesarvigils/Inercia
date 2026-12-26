/*
 * lib/features.js
 *
 * On/off switches shared by the site, the build (vite-partials.js) and the
 * API. Changing one needs a deploy.
 *
 * MEMBERSHIPS_OPEN: whether Inercia is selling memberships.
 *   false: nobody can subscribe or upgrade (api/subscription/create.js and
 *   upgrade.js answer 403) and the site stops offering them: menu, footer,
 *   profile, the cash option and SEO texts; /suscripcion says they're paused.
 *   Members who already have one keep everything until it ends: benefits,
 *   cash payment, the profile card and CANCELAR MEMBRESÍA. PayPal keeps
 *   charging them, so status, cancel, activate and the webhook never turn off.
 *
 * COINS_VISIBLE: whether customers see their Inercia Coins in PERFIL. Off
 *   until it's decided what they can be exchanged for. The coins themselves
 *   are awarded by api/cron/award-coins.js, which this doesn't touch. The demo
 *   site (documentation/demo.md) always shows them.
 *
 * To reopen memberships: set it to true, and restore the memberships entries in
 * public/llms.txt and public/sitemap.xml (static files, edited by hand).
 */
export const MEMBERSHIPS_OPEN = false;
export const COINS_VISIBLE = false;
