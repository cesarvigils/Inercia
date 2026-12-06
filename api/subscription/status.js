/*
 * GET /api/subscription/status
 *
 * Whether the signed-in user has an active membership, which is what
 * unlocks the cash ("efectivo") payment option. js/reservas.js's
 * loadPaymentAccess() calls this on login and only reads `active`.
 *
 * Reads the memberships/{uid} copy kept in sync by the PayPal webhook (see
 * api/_lib/membership.js). If that copy looks stale — still ACTIVE a day
 * past its renewal date — it re-checks PayPal before answering; if PayPal
 * can't be reached, the stored copy is used as is.
 *
 * Response: { active, status, subscriptionId, nextBillingTime, paidThrough,
 *             tier, period }
 *   status is PayPal's subscription status, or 'NONE' with no membership.
 *   tier is 'Nula' | 'Gold' | 'Platino' | 'Zafiro', or null when an active
 *   membership's plan can't be read from PayPal right now; period is the
 *   plan's billing period ('mensual', 'trimestral', 'semestral', 'anual')
 *   or null. See api/_lib/membership-plans.js.
 *
 *   With a tier that has perks (lib/membership-perks.js) it also returns
 *   freeHoursUsed: { 'YYYY-MM': hours } for every month with free hours
 *   already used, so the booking page can preview the member price. The
 *   price itself is always recalculated by the booking endpoints.
 */

import { method, json, fail, requireUser, rateLimit } from '../_lib/http.js';
import {
    getMembership,
    needsResync,
    syncSubscription,
    membershipPayload
} from '../_lib/membership.js';
import { getPlan, membershipTier } from '../_lib/membership-plans.js';
import { memberReservations, stillHoldsFreeHours } from '../_lib/member-pricing.js';
import { freeHoursUsed, monthOf, perksFor } from '../../lib/membership-perks.js';

// Horas gratis usadas por mes (solo meses con alguna).
async function freeHoursByMonth(uid) {
    const live = (await memberReservations(uid)).filter((reservation) => stillHoldsFreeHours(reservation, null));
    const months = [...new Set(live.map((reservation) => monthOf(reservation.date)).filter(Boolean))];
    return Object.fromEntries(
        months
            .map((month) => [month, freeHoursUsed(live, month)])
            .filter(([, hours]) => hours > 0)
    );
}

export default async function handler(req, res) {
    try {
        if (!method(req, res, ['GET'])) return;

        const user = await requireUser(req);

        if (!rateLimit(req, res, { key: `subscription-status:${user.uid}`, limit: 30, windowMs: 60_000 })) return;

        let membership = await getMembership(user.uid);

        if (needsResync(membership)) {
            try {
                const synced = await syncSubscription(membership.subscriptionId);
                if (synced.uid === user.uid && synced.membership) membership = synced.membership;
            } catch (error) {
                console.warn('[SUBSCRIPTION STATUS] No se pudo refrescar desde PayPal:', error.message);
            }
        }

        const payload = membershipPayload(membership);
        const plan = payload.active && membership?.planId
            ? await getPlan(membership.planId)
            : null;

        const tier = membershipTier(membership, plan);
        let freeHoursUsed = null;

        if (perksFor(tier)) {
            try {
                freeHoursUsed = await freeHoursByMonth(user.uid);
            } catch (error) {
                console.warn('[SUBSCRIPTION STATUS] No se pudieron contar las horas gratis:', error.message);
            }
        }

        return json(res, 200, {
            ...payload,
            tier,
            period: payload.active ? plan?.period || null : null,
            freeHoursUsed
        });
    } catch (error) {
        return fail(res, error);
    }
}
