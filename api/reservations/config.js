/*
 * GET /api/reservations/config[?code=CODIGO]
 *
 * Public bootstrap endpoint for the booking page: returns the current
 * booking rules (getConfig() — hours, prices, booking window,
 * tuesdayPromotion, etc, see api/_lib/reservations.js), the list of active
 * rigs sorted for display, and every active promotion WITHOUT a code
 * (normalized by lib/pricing-engine.js, code and use limits stripped). The
 * page filters them per day itself (calendar tags, the promo banner and the
 * price preview use the same engine the server charges with).
 *
 * ?code=CODIGO also returns `codePromo` (that code's promotion, public
 * fields only) or `codeError` when it doesn't exist / isn't active. It's
 * only a preview: api/_lib/booking-pricing.js checks the code again, with
 * its use limits, when the booking is made.
 */

import { method, json, fail, rateLimit } from '../_lib/http.js';
import { getConfig, getPromotions, getActiveRigs } from '../_lib/reservations.js';
import { normalizeCode, publicPromo } from '../../lib/pricing-engine.js';

export default async function handler(req, res) {
    try {
        if (!method(req, res, ['GET'])) return;
        if (!rateLimit(req, res, { limit: 30, windowMs: 60_000 })) return;

        const [config, allRigs, promotions] = await Promise.all([getConfig(), getActiveRigs(), getPromotions()]);
        const rigs = allRigs.sort((a, b) => (a.sort || 0) - (b.sort || 0));
        const body = {
            config,
            rigs,
            promotions: promotions.filter((promo) => !promo.code).map(publicPromo)
        };

        const typed = String(req.query?.code || '').trim();
        if (typed) {
            const wanted = normalizeCode(typed);
            const promo = wanted && promotions.find((item) => item.code === wanted);
            if (promo) body.codePromo = { ...publicPromo(promo), code: promo.code };
            else body.codeError = 'Ese código no existe o ya no está activo.';
        }

        res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=300');
        json(res, 200, body);
    } catch (e) {
        fail(res, e);
    }
}
