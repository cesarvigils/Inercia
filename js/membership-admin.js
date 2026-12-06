/*
 * Membresías desde el panel (USUARIOS): dar, extender y quitar una
 * membresía a mano, sin PayPal. Lógica pura, sin DOM ni Firebase (ver
 * tests/membership-admin.test.mjs).
 *
 * El documento es memberships/{uid}, el mismo que escribe el sitio cuando
 * alguien se suscribe por PayPal. Una dada a mano lleva:
 *   { uid, source: 'manual', tier, status: 'ACTIVE' | 'REVOKED',
 *     paidThrough (ISO), grantedBy, grantedAt, note, updatedAt }
 * El sitio (api/_lib/membership.js, rama main) la toma como activa hasta
 * paidThrough, con los beneficios de su nivel.
 *
 * Nunca se escribe encima de una membresía de PayPal que sigue vigente: la
 * paga el cliente y la maneja PayPal. (Las reglas de Firestore también
 * impiden pisar una de PayPal ACTIVE o SUSPENDED.)
 */

export const MANUAL_TIERS = ["Gold", "Platino", "Zafiro"];

export const PERIOD_UNITS = {
    dias: { label: "DÍAS", one: "día", many: "días" },
    semanas: { label: "SEMANAS", one: "semana", many: "semanas" },
    meses: { label: "MESES", one: "mes", many: "meses" },
    anios: { label: "AÑOS", one: "año", many: "años" }
};

const DAY = 24 * 60 * 60 * 1000;

const toMs = (value) => {
    if (!value) return null;
    if (typeof value.toMillis === "function") return value.toMillis();
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
};

/*
 * fromMs + amount unidades. Meses y años no se pasan de fin de mes: 31 de
 * enero + 1 mes = 28/29 de febrero.
 */
export function addPeriod(fromMs, amount, unit) {
    const n = Number(amount);
    if (!Number.isInteger(n) || n < 1) return null;

    if (unit === "dias") return fromMs + n * DAY;
    if (unit === "semanas") return fromMs + n * 7 * DAY;
    if (unit !== "meses" && unit !== "anios") return null;

    const months = unit === "anios" ? n * 12 : n;
    const date = new Date(fromMs);
    const day = date.getUTCDate();
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + months);
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, lastDay));
    return date.getTime();
}

/*
 * Estado de un memberships/{uid} para mostrar en el panel:
 * { active, source: 'manual'|'paypal'|null, tier, until (ms), label, canGrant, reason }
 */
export function membershipState(membership, now = Date.now()) {
    if (!membership) {
        return { active: false, source: null, tier: null, until: null, label: "", canGrant: true, reason: "" };
    }

    if (membership.source === "manual") {
        const until = toMs(membership.paidThrough);
        const active = membership.status === "ACTIVE" && until !== null && until > now;
        return {
            active,
            source: "manual",
            tier: MANUAL_TIERS.includes(membership.tier) ? membership.tier : null,
            until,
            label: active ? String(membership.tier || "").toUpperCase() : membership.status === "REVOKED" ? "QUITADA" : "VENCIDA",
            canGrant: true,
            reason: ""
        };
    }

    // PayPal: ACTIVE vale; CANCELLED vale hasta el fin del período pagado.
    const paidThrough = toMs(membership.paidThrough);
    const active =
        membership.status === "ACTIVE" ||
        (membership.status === "CANCELLED" && paidThrough !== null && paidThrough > now);

    return {
        active,
        source: "paypal",
        tier: null,
        until: membership.status === "ACTIVE" ? toMs(membership.nextBillingTime) : paidThrough,
        // Una de PayPal ACTIVE se renueva sola: no "vence".
        renews: membership.status === "ACTIVE",
        label: active ? "PAYPAL" : "",
        canGrant: !active,
        reason: active ? "Tiene una membresía de PayPal vigente: la maneja PayPal, no se puede cambiar desde el panel." : ""
    };
}

/*
 * DAR / EXTENDER. Si ya tiene una manual vigente, el tiempo se suma desde
 * su vencimiento (extender); si no, desde ahora. Devuelve { doc } o { error }.
 */
export function buildGrant({ uid, existing = null, tier, amount, unit, note = "", adminUid, now = Date.now() }) {
    const state = membershipState(existing, now);
    if (!state.canGrant) return { error: state.reason };
    if (!uid) return { error: "Falta el usuario." };
    if (!MANUAL_TIERS.includes(tier)) return { error: "Elegí el nivel: Gold, Platino o Zafiro." };

    const n = Number(amount);
    if (!Number.isInteger(n) || n < 1 || n > 1000) return { error: "La duración tiene que ser un número entero de 1 a 1000." };
    if (!PERIOD_UNITS[unit]) return { error: "Elegí días, semanas, meses o años." };

    const from = state.active && state.source === "manual" ? Math.max(now, state.until) : now;
    const until = addPeriod(from, n, unit);
    if (until === null) return { error: "No se pudo calcular el vencimiento." };

    return {
        doc: {
            uid,
            source: "manual",
            tier,
            status: "ACTIVE",
            paidThrough: new Date(until).toISOString(),
            grantedBy: adminUid,
            note: String(note || "").trim().slice(0, 200)
        },
        extended: state.active && state.source === "manual",
        until
    };
}

/* QUITAR: solo una manual. */
export function buildRevoke({ existing, adminUid }) {
    if (existing?.source !== "manual") return { error: "Solo se puede quitar una membresía dada desde el panel." };
    return { doc: { status: "REVOKED", revokedBy: adminUid } };
}

/*
 * Las que vencen en los próximos `days` días (vigentes y que no se renuevan
 * solas), la más próxima primero.
 */
export function expiringSoon(rows, { days = 7, now = Date.now() } = {}) {
    return rows
        .filter(
            (row) =>
                row.membership?.active &&
                !row.membership.renews &&
                row.membership.until != null &&
                row.membership.until <= now + days * DAY
        )
        .sort((a, b) => a.membership.until - b.membership.until);
}

export function periodLabel(amount, unit) {
    const names = PERIOD_UNITS[unit];
    if (!names) return "";
    return `${amount} ${Number(amount) === 1 ? names.one : names.many}`;
}
