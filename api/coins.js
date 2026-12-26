/*
 * GET /api/coins
 *
 * INERCIA COINS del cliente con sesión: saldo y últimos movimientos.
 * Lo usa PERFIL (js/profile/coins.js) cuando COINS_VISIBLE está encendido
 * (lib/features.js). Por ahora está apagado.
 *
 * Respuesta: { name, balance, earned, reversed, lempirasPerCoin,
 *              history: [{ type, coins, reservationCode, date, createdAt }] }
 */

import { json, method, fail, rateLimit, requireUser } from './_lib/http.js';
import { getCoinAccount, getCoinSettings } from './_lib/coins.js';
import { COINS_NAME } from '../lib/coins.js';

export default async function handler(req, res) {
    try {
        if (!method(req, res, ['GET'])) return;

        const user = await requireUser(req);
        if (!rateLimit(req, res, { key: `coins:${user.uid}`, limit: 30, windowMs: 60_000 })) return;

        const [account, settings] = await Promise.all([getCoinAccount(user.uid), getCoinSettings()]);

        res.setHeader('Cache-Control', 'private, no-store');
        return json(res, 200, { name: COINS_NAME, lempirasPerCoin: settings.lempirasPerCoin, ...account });
    } catch (error) {
        return fail(res, error);
    }
}
