/*
 * POST /api/reservations/change-request
 *
 * El cliente pide cambiar la fecha / hora de su reserva, o cancelarla.
 * Solo crea la solicitud: un admin la aprueba o la rechaza en el panel.
 * Reglas y forma de los datos: api/_lib/change-requests.js.
 *
 * Body: { reservationId, type: 'reschedule' | 'cancel', date?, time?, note? }
 * Respuesta 201: { request: { id, type, requested, status: 'pending' } }
 */

import { json, method, fail, rateLimit, requireUser } from '../_lib/http.js';
import { createChangeRequest } from '../_lib/change-requests.js';

export default async function handler(req, res) {
    try {
        if (!method(req, res, ['POST'])) return;

        const user = await requireUser(req);
        if (!rateLimit(req, res, { key: `change:${user.uid}`, limit: 5, windowMs: 60_000 })) return;

        const request = await createChangeRequest(user, req.body || {});
        return json(res, 201, { request });
    } catch (error) {
        return fail(res, error);
    }
}
