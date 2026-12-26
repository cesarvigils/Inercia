/*
 * js/profile/coins.js
 *
 * INERCIA COINS for the profile, from GET /api/coins. Only loaded when
 * COINS_VISIBLE is on (lib/features.js) or in the demo.
 *
 * Result of loadCoins(): { state: 'ready', balance, lempirasPerCoin,
 * history: [{ type, coins, reservationCode, date }] } or { state: 'unavailable' }.
 */

import { getJson } from './api.js';

export async function loadCoins(user) {
    try {
        const data = await getJson('/api/coins', { user });
        return {
            state: 'ready',
            balance: Number(data.balance) || 0,
            lempirasPerCoin: Number(data.lempirasPerCoin) || 0,
            history: Array.isArray(data.history) ? data.history.slice(0, 10) : []
        };
    } catch (error) {
        console.warn('[PERFIL] No se pudieron leer los coins:', error.message);
        return { state: 'unavailable' };
    }
}
