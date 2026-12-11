/*
 * js/roles.js
 *
 * Panel roles, read from adminUsers/{uid} ({ enabled, role }).
 *   admin  - every page.
 *   worker - RESERVAS (can view and change bookings, but a booking is
 *            cancelled instead of deleted), RIGS (view only) and
 *            SOLICITUDES.
 * firestore.rules enforces the same split (isAdmin / isStaff); hiding a
 * page here is only the visible half.
 */

export const ROLE_VIEWS = {
    admin: null,
    worker: ['reservas', 'rigs', 'solicitudes']
};

export function roleOf(adminDoc) {
    if (!adminDoc || adminDoc.enabled !== true) return null;
    const role = adminDoc.role ?? 'admin';
    return Object.hasOwn(ROLE_VIEWS, role) ? role : null;
}

export function canSeeView(role, view) {
    if (!role) return false;
    const views = ROLE_VIEWS[role];
    return views === null || views.includes(view);
}

export const isAdminRole = (role) => role === 'admin';
