/*
 * Lógica (sin DOM ni Firebase) de lo que el panel muestra del bot de
 * WhatsApp: tarjeta BOT (salud, gráficos, mensajes fallidos), los
 * indicadores de WhatsApp en cada reserva y los ajustes del bot en
 * CONFIGURACIÓN. Se prueba en tests/bot-panel.test.mjs.
 *
 * Los nombres de campos son los que escribe el bot
 * (InerciaWhatsappBOT: lib/heartbeat.js, lib/reservations.js,
 * lib/botConfig.js). Si se cambian allá, cambiarlos acá.
 */

/* ---------- salud de la computadora ---------- */

const GB = 1024 ** 3;
const gb = (bytes) => `${(bytes / GB).toFixed(1)} GB`;
const pct = (value) => `${Math.round(value)}%`;
const isNum = (value) => typeof value === 'number' && Number.isFinite(value);

export function healthRows(health) {
    const h = health || {};
    const gpu = h.gpu || null;

    const ram =
        isNum(h.ramUsed) && isNum(h.ramTotal) && h.ramTotal > 0
            ? `${gb(h.ramUsed)} / ${gb(h.ramTotal)} (${pct((h.ramUsed / h.ramTotal) * 100)})`
            : 'N/D';

    let vram = 'N/D';
    if (gpu && isNum(gpu.vramTotalMb)) {
        vram = isNum(gpu.vramUsedMb)
            ? `${(gpu.vramUsedMb / 1024).toFixed(1)} / ${(gpu.vramTotalMb / 1024).toFixed(1)} GB (${pct((gpu.vramUsedMb / gpu.vramTotalMb) * 100)})`
            : `${(gpu.vramTotalMb / 1024).toFixed(1)} GB (uso N/D)`;
    }

    return [
        ['CPU', isNum(h.cpuLoad) ? `${pct(h.cpuLoad)}${isNum(h.cores) ? ` · ${h.cores} núcleos` : ''}` : 'N/D'],
        ['TEMP. CPU', isNum(h.cpuTemp) ? `${Math.round(h.cpuTemp)} °C` : 'N/D'],
        ['RAM', ram],
        ['RAM DEL BOT', isNum(h.botRss) ? gb(h.botRss) : 'N/D'],
        ['VRAM', vram],
        ['GPU', gpu ? `${gpu.name || 'GPU'}${isNum(gpu.tempC) ? ` · ${Math.round(gpu.tempC)} °C` : ''}` : 'N/D']
    ];
}

export function formatUptime(startMs, now = Date.now()) {
    if (!isNum(startMs)) return 'N/D';
    const minutes = Math.max(0, Math.floor((now - startMs) / 60000));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    if (days) return `${days} ${days === 1 ? 'día' : 'días'} ${hours} h`;
    if (hours) return `${hours} h ${minutes % 60} min`;
    return `${minutes} min`;
}

/*
 * Línea de un gráfico chico (SVG). points: [{ t, [key]: valor }]
 * Devuelve { path, last } o null si no hay datos. Escala 0..max.
 */
export function sparkline(points, key, { width = 220, height = 48, max = 100 } = {}) {
    const values = (Array.isArray(points) ? points : [])
        .filter((point) => isNum(point?.t) && isNum(point?.[key]))
        .sort((a, b) => a.t - b.t);

    if (!values.length) return null;

    const top = Math.max(max, ...values.map((point) => point[key]));
    const first = values[0].t;
    const span = Math.max(values.at(-1).t - first, 1);
    const pad = 2;

    const coords = values.map((point) => {
        const x = values.length === 1 ? width : pad + ((point.t - first) / span) * (width - pad * 2);
        const y = height - pad - (Math.max(0, point[key]) / top) * (height - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const path = values.length === 1 ? `M0,${coords[0].split(',')[1]} L${coords[0]}` : `M${coords.join(' L')}`;
    return { path, last: values.at(-1)[key] };
}

/* ---------- WhatsApp por reserva ---------- */

// Mensajes al cliente, en el orden en que salen.
export const WHATSAPP_STEPS = [
    ['pendingStatus', 'RECIBIDA'],
    ['approvedStatus', 'CONFIRMADA'],
    ['pdfStatus', 'PDF'],
    ['updateStatus', 'ACTUALIZADA'],
    ['reminderStatus', 'RECORDATORIO'],
    ['thanksStatus', 'GRACIAS'],
    ['closedStatus', 'CANCELADA / RECHAZADA'],
    ['requestStatus', 'RESPUESTA A SOLICITUD']
];

const STATE_LABEL = {
    sent: 'enviado',
    failed: 'falló',
    pending: 'en cola',
    sending: 'enviando',
    skipped: 'no aplica'
};

export function whatsappChips(reservation) {
    const whatsapp = reservation?.confirmation?.whatsapp || {};

    return WHATSAPP_STEPS.filter(([field]) => whatsapp[field]).map(([field, label]) => {
        const state = STATE_LABEL[whatsapp[field]] ? whatsapp[field] : 'pending';
        const error = whatsapp[`${field}Error`];
        const retryAt = whatsapp[`${field}RetryAt`];
        let title = `${label}: ${STATE_LABEL[state]}`;
        if (error) title += ` — ${error}`;
        if (state === 'pending' && retryAt) title += ' (reintento programado)';
        return { field, label, state, title };
    });
}

/* ---------- mensajes fallidos ---------- */

// Los que se pueden volver a intentar desde el panel, y cuándo tiene sentido.
const RETRYABLE = {
    pendingStatus: (reservation) => reservation.status === 'pending',
    approvedStatus: (reservation) => reservation.status === 'approved',
    updateStatus: (reservation) => reservation.status === 'approved'
};

export function canRetry(reservation, field) {
    return Boolean(RETRYABLE[field]?.(reservation));
}

/*
 * Mensajes al cliente que quedaron en "failed", de reservas desde ayer
 * en adelante (lo viejo ya no se puede arreglar). Más próximas primero.
 */
export function failedMessages(reservations, today) {
    const items = [];

    for (const reservation of reservations || []) {
        if (String(reservation?.date || '') < previousDay(today)) continue;
        const whatsapp = reservation?.confirmation?.whatsapp || {};

        for (const [field, label] of WHATSAPP_STEPS) {
            if (field === 'pdfStatus' || whatsapp[field] !== 'failed') continue;
            items.push({
                reservation,
                field,
                label,
                error: whatsapp[`${field}Error`] || 'Sin detalle',
                retryable: canRetry(reservation, field)
            });
        }
    }

    return items.sort((a, b) =>
        `${a.reservation.date} ${a.reservation.time}`.localeCompare(`${b.reservation.date} ${b.reservation.time}`)
    );
}

function previousDay(dateString) {
    const [year, month, day] = String(dateString).split('-').map(Number);
    if (!year) return '';
    return new Date(Date.UTC(year, month - 1, day - 1, 12)).toISOString().slice(0, 10);
}

/*
 * Qué escribir en la reserva para que el bot lo vuelva a intentar:
 * el estado vuelve a "pending" y se borran los rastros del fallo
 * (los reintentos empiezan de cero). `remove` son campos a borrar
 * con deleteField().
 */
export function retryUpdate(field) {
    const base = `confirmation.whatsapp.${field}`;
    const remove = ['Error', 'Attempts', 'RetryAt', 'FailedAt', 'ClaimedAt'].map((suffix) => `${base}${suffix}`);
    if (field === 'updateStatus') remove.push('confirmation.whatsapp.updateFailedKey');
    return { set: { [base]: 'pending' }, remove };
}

/* ---------- ajustes del bot (settings/botConfig) ---------- */

// Mismos valores por defecto y rangos que el bot (lib/botConfig.js).
export const BOT_CONFIG_LIMITS = {
    reminders: [15, 1440],
    thanks: [5, 720],
    autoReply: [1, 120],
    pendingNudge: [5, 720]
};

export const BOT_CONFIG_DEFAULTS = {
    reminders: { enabled: true, minutesBefore: 120 },
    thanks: { enabled: true, minutesAfter: 30, reviewUrl: '' },
    autoReply: { enabled: true, minutes: 5 },
    pendingNudge: { enabled: true, minutes: 30 },
    tomorrowSummary: { enabled: true, time: '20:00' },
    quietHours: { enabled: true, start: '22:00', end: '07:00' },
    selfService: { enabled: true }
};

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const MINUTE_FIELD = { reminders: 'minutesBefore', thanks: 'minutesAfter', autoReply: 'minutes', pendingNudge: 'minutes' };

// Link para la reseña de Google: '' si está vacío, null si no es un https válido.
function reviewLink(value) {
    const text = String(value || '').trim();
    if (!text) return '';
    try {
        const url = new URL(text);
        return url.protocol === 'https:' && text.length <= 300 ? url.href : null;
    } catch {
        return null;
    }
}

export function readBotConfig(raw) {
    const data = raw && typeof raw === 'object' ? raw : {};
    const out = {};

    for (const [key, defaults] of Object.entries(BOT_CONFIG_DEFAULTS)) {
        const section = data[key] && typeof data[key] === 'object' ? data[key] : {};
        out[key] = { ...defaults };
        if (typeof section.enabled === 'boolean') out[key].enabled = section.enabled;

        const minuteField = MINUTE_FIELD[key];
        if (minuteField && isNum(Number(section[minuteField])) && section[minuteField] !== null && section[minuteField] !== '') {
            const [min, max] = BOT_CONFIG_LIMITS[key];
            out[key][minuteField] = Math.min(max, Math.max(min, Math.round(Number(section[minuteField]))));
        }
        // Campos de hora (resumen de mañana, horas de silencio).
        for (const [field, fallback] of Object.entries(defaults)) {
            if (typeof fallback === 'string' && TIME_RE.test(String(section[field] || ''))) {
                out[key][field] = section[field];
            }
        }
    }
    out.thanks.reviewUrl = reviewLink(data.thanks?.reviewUrl) || '';

    return out;
}

const LABELS = {
    reminders: 'El recordatorio',
    thanks: 'El agradecimiento',
    autoReply: 'La respuesta automática',
    pendingNudge: 'El aviso de pendientes'
};

/*
 * Del formulario a lo que se guarda. form: { reminders: { enabled,
 * minutesBefore }, ..., tomorrowSummary: { enabled, time } } con los
 * valores tal cual vienen de los inputs. Devuelve { payload } o { error }.
 */
export function buildBotConfigPayload(form) {
    const payload = {};

    for (const key of Object.keys(BOT_CONFIG_DEFAULTS)) {
        const section = form?.[key] || {};
        payload[key] = { enabled: Boolean(section.enabled) };

        const minuteField = MINUTE_FIELD[key];
        if (minuteField) {
            const value = Number(section[minuteField]);
            const [min, max] = BOT_CONFIG_LIMITS[key];
            if (String(section[minuteField] ?? '').trim() === '' || !Number.isInteger(value) || value < min || value > max) {
                return { error: `${LABELS[key]}: poné un número entero de minutos entre ${min} y ${max}.` };
            }
            payload[key][minuteField] = value;
        }
    }

    payload.thanks.reviewUrl = reviewLink(form?.thanks?.reviewUrl);
    if (payload.thanks.reviewUrl === null) {
        return { error: 'El link de la reseña tiene que empezar con https://' };
    }

    const time = String(form?.tomorrowSummary?.time || '');
    if (!TIME_RE.test(time)) {
        return { error: 'El resumen de mañana: elegí una hora válida.' };
    }
    payload.tomorrowSummary.time = time;

    const start = String(form?.quietHours?.start || '');
    const end = String(form?.quietHours?.end || '');
    if (!TIME_RE.test(start) || !TIME_RE.test(end)) {
        return { error: 'Horas de silencio: elegí la hora de inicio y de fin.' };
    }
    if (payload.quietHours.enabled && start === end) {
        return { error: 'Horas de silencio: el inicio y el fin no pueden ser la misma hora.' };
    }
    payload.quietHours.start = start;
    payload.quietHours.end = end;

    return { payload };
}


/* ---------------- actualizaciones y caídas (settings/botStatus) ---------------- */

const clock = (ms) => new Date(ms).toLocaleTimeString('es-HN', { hour: 'numeric', minute: '2-digit' });
const dayClock = (ms, now) => {
    const sameDay = new Date(ms).toDateString() === new Date(now).toDateString();
    return sameDay
        ? clock(ms)
        : `${new Date(ms).toLocaleDateString('es-HN', { day: 'numeric', month: 'short' })} ${clock(ms)}`;
};

function ago(ms, now) {
    const minutes = Math.max(0, Math.round((now - ms) / 60000));
    if (minutes < 1) return 'recién';
    if (minutes < 60) return `hace ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return hours < 24 ? `hace ${hours} h` : `hace ${Math.floor(hours / 24)} d`;
}

const UPDATE_STATES = {
    up_to_date: { tone: 'ok', label: 'Al día' },
    installing: { tone: 'warn', label: 'Instalando' },
    installed: { tone: 'ok', label: 'Actualizado' },
    retry: { tone: 'warn', label: 'Reintentando (sin conexión)' },
    blocked: { tone: 'error', label: 'Trabada' },
    error: { tone: 'error', label: 'Error al revisar' }
};

/*
 * settings/botStatus.update -> { tone, label, detail } para la tarjeta BOT.
 * null si el bot todavía no reportó (versión vieja o recién arrancó).
 */
export function updateSummary(update, now = Date.now()) {
    if (!update || typeof update !== 'object' || !update.state) return null;
    const state = UPDATE_STATES[update.state] || { tone: 'warn', label: String(update.state) };
    const parts = [];
    if (update.current) parts.push(`instalada v${update.current}`);
    if (update.latest && update.latest !== update.current) parts.push(`en GitHub v${update.latest}`);
    if (Number(update.checkedAt)) parts.push(`revisado ${ago(Number(update.checkedAt), now)}`);
    return { tone: state.tone, label: state.label, detail: parts.join(' · '), reason: update.reason || '' };
}

const OUTAGE_KINDS = { whatsapp: 'WhatsApp desconectado', firebase: 'Firebase sin conexión', bot: 'Bot apagado o sin internet' };

function duration(minutes) {
    const value = Math.max(1, Math.round(Number(minutes) || 0));
    if (value < 60) return `${value} min`;
    const hours = Math.floor(value / 60);
    return `${hours} h${value % 60 ? ` ${value % 60} min` : ''}`;
}

// settings/botStatus.outages -> filas para la tarjeta, la más reciente primero.
export function outageRows(outages, now = Date.now()) {
    if (!Array.isArray(outages)) return [];
    return outages
        .filter((item) => Number(item?.start))
        .sort((a, b) => Number(b.start) - Number(a.start))
        .map((item) => {
            const start = Number(item.start);
            const end = Number(item.end) || null;
            const caughtUp = Number(item.caughtUp) > 0 ? ` · ${item.caughtUp} mensaje${item.caughtUp === 1 ? '' : 's'} al volver` : '';
            return {
                ongoing: !end,
                label: OUTAGE_KINDS[item.kind] || String(item.kind || 'Caída'),
                when: end ? `${dayClock(start, now)} – ${clock(end)}` : `desde ${dayClock(start, now)}`,
                detail: `${end ? duration(item.minutes) : `${duration((now - start) / 60000)}, sigue`}${caughtUp}`
            };
        });
}
