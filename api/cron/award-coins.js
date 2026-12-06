/*
 * GET /api/cron/award-coins
 *
 * Vercel Cron diario (vercel.json "crons"): acredita INERCIA COINS por las
 * reservas aprobadas que ya terminaron y descuenta las que se cancelaron o
 * rechazaron después. Toda la lógica está en api/_lib/coins.js.
 *
 * Auth: igual que cleanup-proofs, Vercel manda
 * `Authorization: Bearer <CRON_SECRET>`. Sin CRON_SECRET rechaza todo.
 *
 * Opcional: COINS_LOOKBACK_DAYS (por defecto 7 días hacia atrás).
 */

import { json, method, fail } from '../_lib/http.js';
import { runCoinAwards, DEFAULT_LOOKBACK_DAYS } from '../_lib/coins.js';

function authorized(req) {
    const secret = process.env.CRON_SECRET;
    if (!secret) return false;
    return req.headers.authorization === `Bearer ${secret}`;
}

export default async function handler(req, res) {
    if (!method(req, res, ['GET'])) return;

    if (!authorized(req)) {
        return json(res, 401, { error: 'No autorizado.' });
    }

    try {
        const days = Number(process.env.COINS_LOOKBACK_DAYS) || DEFAULT_LOOKBACK_DAYS;
        const summary = await runCoinAwards({ days, log: (line) => console.log('[CRON COINS]', line) });

        console.log('[CRON COINS] Resumen:', JSON.stringify(summary));

        return json(res, 200, { ok: true, ...summary });
    } catch (error) {
        return fail(res, error);
    }
}
