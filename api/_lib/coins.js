/*
 * api/_lib/coins.js
 *
 * INERCIA COINS: acreditar, descontar y leer el saldo. Las reglas (cuántos
 * coins da una reserva) están en lib/coins.js.
 *
 * Colecciones (solo el servidor escribe; ver firestore.rules):
 *   coinBalances/{uid}   { uid, balance, earned, reversed, updatedAt }
 *   coinLedger/{id}      un movimiento por documento:
 *                        { uid, type: 'earn' | 'reversal', coins,
 *                          reservationId, reservationCode, date, amount,
 *                          tier, multiplier, lempirasPerCoin, createdAt }
 *
 * El id del movimiento sale de la reserva (reservation_<id> y
 * reservation_<id>_reversal), así que correr el proceso dos veces nunca
 * acredita dos veces: la transacción ve que el movimiento ya existe.
 *
 * runCoinAwards() lo llama el cron diario (api/cron/award-coins.js): revisa
 * las reservas de los últimos días, acredita las aprobadas que ya
 * terminaron y descuenta las que se cancelaron o rechazaron después.
 */

import { adminDb } from './firebase-admin.js';
import { addDays, localParts } from './reservations.js';
import { memberTier } from './member-pricing.js';
import {
    COIN_REVERSAL_STATUSES,
    bookingTier,
    coinMultiplier,
    coinsForReservation,
    earnEntryId,
    normalizeCoinSettings,
    paidAmount,
    reservationEnded,
    reversalEntryId
} from '../../lib/coins.js';

export const DEFAULT_LOOKBACK_DAYS = 7;

export async function getCoinSettings() {
    const snapshot = await adminDb.doc('settings/coins').get();
    return normalizeCoinSettings(snapshot.exists ? snapshot.data() : {});
}

function balanceRef(uid) {
    return adminDb.doc(`coinBalances/${uid}`);
}

function ledgerRef(id) {
    return adminDb.doc(`coinLedger/${id}`);
}

function emptyBalance(uid) {
    return { uid, balance: 0, earned: 0, reversed: 0 };
}

/*
 * Acredita una reserva (una sola vez). tier: la membresía que cuenta (null
 * = sin membresía). Devuelve { status: 'awarded' | 'already' | 'zero', coins }.
 */
export async function awardReservation(reservation, tier, settings, now = new Date()) {
    const coins = coinsForReservation(reservation, tier, settings);
    const earnRef = ledgerRef(earnEntryId(reservation.id));

    return adminDb.runTransaction(async (transaction) => {
        const existing = await transaction.get(earnRef);
        if (existing.exists) return { status: 'already', coins: existing.data().coins || 0 };

        const balanceSnapshot = coins > 0 ? await transaction.get(balanceRef(reservation.uid)) : null;

        // Se guarda aunque sea 0 coins: así la reserva queda revisada.
        transaction.create(earnRef, {
            uid: reservation.uid,
            type: 'earn',
            coins,
            reservationId: reservation.id,
            reservationCode: reservation.code || null,
            date: reservation.date || null,
            amount: paidAmount(reservation),
            tier: tier || null,
            multiplier: coinMultiplier(tier),
            lempirasPerCoin: normalizeCoinSettings(settings).lempirasPerCoin,
            createdAt: now
        });

        if (coins > 0) {
            const current = balanceSnapshot.exists ? { ...emptyBalance(reservation.uid), ...balanceSnapshot.data() } : emptyBalance(reservation.uid);
            transaction.set(balanceRef(reservation.uid), {
                uid: reservation.uid,
                balance: (Number(current.balance) || 0) + coins,
                earned: (Number(current.earned) || 0) + coins,
                reversed: Number(current.reversed) || 0,
                updatedAt: now
            });
        }

        return { status: coins > 0 ? 'awarded' : 'zero', coins };
    });
}

/*
 * Descuenta los coins de una reserva que se canceló o rechazó después de
 * acreditarse. Devuelve { status: 'reversed' | 'not_awarded' | 'already', coins }.
 */
export async function reverseReservation(reservation, now = new Date()) {
    const earnRef = ledgerRef(earnEntryId(reservation.id));
    const reversalRef = ledgerRef(reversalEntryId(reservation.id));

    return adminDb.runTransaction(async (transaction) => {
        const [earn, reversal] = await Promise.all([transaction.get(earnRef), transaction.get(reversalRef)]);
        if (!earn.exists || !(Number(earn.data().coins) > 0)) return { status: 'not_awarded', coins: 0 };
        if (reversal.exists) return { status: 'already', coins: 0 };

        const coins = Number(earn.data().coins);
        const uid = earn.data().uid;
        const balanceSnapshot = await transaction.get(balanceRef(uid));
        const current = balanceSnapshot.exists ? { ...emptyBalance(uid), ...balanceSnapshot.data() } : emptyBalance(uid);

        transaction.create(reversalRef, {
            uid,
            type: 'reversal',
            coins: -coins,
            reservationId: reservation.id,
            reservationCode: reservation.code || null,
            date: reservation.date || null,
            reason: reservation.status || null,
            createdAt: now
        });

        transaction.set(balanceRef(uid), {
            uid,
            balance: (Number(current.balance) || 0) - coins,
            earned: Number(current.earned) || 0,
            reversed: (Number(current.reversed) || 0) + coins,
            updatedAt: now
        });

        return { status: 'reversed', coins };
    });
}

/*
 * El proceso diario. Una sola consulta por rango de fecha (índice automático
 * de "date", sin índice compuesto); el estado se filtra en memoria.
 */
export async function runCoinAwards({ now = new Date(), days = DEFAULT_LOOKBACK_DAYS, log = () => {} } = {}) {
    const settings = await getCoinSettings();
    const summary = { enabled: settings.enabled, checked: 0, awarded: 0, coins: 0, zero: 0, already: 0, reversed: 0, errors: 0 };
    if (!settings.enabled) return summary;

    const today = localParts(now);
    const from = addDays(today.date, -days);

    const snapshot = await adminDb.collection('reservations')
        .where('date', '>=', from)
        .where('date', '<=', today.date)
        .get();

    const tiers = new Map();
    async function tierFor(reservation) {
        const stored = bookingTier(reservation);
        if (stored !== undefined) return stored;
        // Reservas de antes de guardar la membresía: la de hoy.
        if (!tiers.has(reservation.uid)) {
            tiers.set(reservation.uid, await memberTier(reservation.uid).catch(() => null));
        }
        return tiers.get(reservation.uid);
    }

    for (const doc of snapshot.docs) {
        const reservation = { id: doc.id, ...doc.data() };
        if (!reservation.uid) continue;
        summary.checked += 1;

        try {
            if (reservation.status === 'approved' && reservationEnded(reservation, today)) {
                const result = await awardReservation(reservation, await tierFor(reservation), settings, now);
                if (result.status === 'awarded') {
                    summary.awarded += 1;
                    summary.coins += result.coins;
                    log(`+${result.coins} coins a ${reservation.uid} (${reservation.code || reservation.id})`);
                } else {
                    summary[result.status] += 1;
                }
            } else if (COIN_REVERSAL_STATUSES.includes(reservation.status)) {
                const result = await reverseReservation(reservation, now);
                if (result.status === 'reversed') {
                    summary.reversed += 1;
                    log(`-${result.coins} coins a ${reservation.uid} (${reservation.code || reservation.id}, ${reservation.status})`);
                }
            }
        } catch (error) {
            summary.errors += 1;
            log(`Error con ${reservation.code || reservation.id}: ${error.message}`);
        }
    }

    return summary;
}

/* Saldo y últimos movimientos de un cliente (GET /api/coins). */
export async function getCoinAccount(uid, { limit = 20 } = {}) {
    const [balanceSnapshot, ledgerSnapshot] = await Promise.all([
        balanceRef(uid).get(),
        adminDb.collection('coinLedger').where('uid', '==', uid).get()
    ]);

    const balance = balanceSnapshot.exists ? { ...emptyBalance(uid), ...balanceSnapshot.data() } : emptyBalance(uid);
    const time = (value) => (typeof value?.toMillis === 'function' ? value.toMillis() : new Date(value || 0).getTime());

    const history = ledgerSnapshot.docs
        .map((doc) => ({ id: doc.id, ...doc.data() }))
        .filter((entry) => Number(entry.coins) !== 0)
        .sort((a, b) => time(b.createdAt) - time(a.createdAt))
        .slice(0, limit)
        .map((entry) => ({
            type: entry.type,
            coins: Number(entry.coins) || 0,
            reservationCode: entry.reservationCode || null,
            date: entry.date || null,
            createdAt: new Date(time(entry.createdAt)).toISOString()
        }));

    return {
        balance: Number(balance.balance) || 0,
        earned: Number(balance.earned) || 0,
        reversed: Number(balance.reversed) || 0,
        history
    };
}
