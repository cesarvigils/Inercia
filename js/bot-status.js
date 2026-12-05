/*
 * Punto de estado del bot de WhatsApp (abajo en el menú).
 *
 * El bot escribe settings/botStatus cada 2 minutos:
 *   { lastSeen, whatsapp, version, host, startedAt }
 *
 *  verde    -> latido reciente y WhatsApp conectado
 *  amarillo -> el bot corre pero WhatsApp está desconectado
 *  rojo     -> sin latido hace más de 5 minutos (apagado o sin internet)
 *
 * Costo: 1 lectura al entrar + 1 por latido (~720/día con el panel abierto).
 */

const STALE_MS = 5 * 60 * 1000;

function millis(value) {
    if (!value) return null;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.seconds === 'number') return value.seconds * 1000;
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? null : ms;
}

function ago(ms) {
    const minutes = Math.max(1, Math.round(ms / 60000));
    if (minutes < 60) return `hace ${minutes} min`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `hace ${hours} h`;
    return `hace ${Math.round(hours / 24)} días`;
}

export function botStatusView(data, now = Date.now()) {
    if (data?.denied) {
        return {
            state: 'off',
            label: 'BOT: SIN PERMISO',
            title: 'Las reglas de Firestore no dejan leer settings/botStatus. Ver README: Indicador del bot de WhatsApp.'
        };
    }

    const lastSeen = millis(data?.lastSeen);

    if (!lastSeen) {
        return { state: 'off', label: 'BOT: SIN DATOS', title: 'El bot todavía no reportó su estado.' };
    }

    const version = data.version ? ` · v${data.version}` : '';
    const age = now - lastSeen;

    if (age > STALE_MS) {
        return { state: 'off', label: `BOT APAGADO · ${ago(age)}`, title: `Último latido ${ago(age)}${version}` };
    }

    if (data.whatsappState === 'stopped') {
        return { state: 'off', label: 'BOT APAGADO', title: `El bot se cerró ${ago(Math.max(age, 60000))}${version}` };
    }

    if (data.whatsappState === 'qr') {
        return { state: 'warn', label: 'BOT: ESCANEAR QR', title: `WhatsApp pide vincular el teléfono. Tocá para ver el QR${version}` };
    }

    if (data.whatsappState === 'connecting') {
        return { state: 'warn', label: 'BOT: CONECTANDO…', title: `El bot está abriendo WhatsApp${version}` };
    }

    if (data.whatsapp === false) {
        return { state: 'warn', label: 'BOT: WHATSAPP DESCONECTADO', title: `El bot corre pero WhatsApp no está conectado${version}` };
    }

    return { state: 'ok', label: 'BOT EN LÍNEA', title: `Último latido ${ago(Math.max(age, 60000))}${version}` };
}

/**
 * Engancha el indicador. `subscribe(onData, onError)` envuelve el onSnapshot
 * de settings/botStatus (así este archivo no depende de Firebase y se prueba
 * en node). onChange(data) recibe cada actualización (la tarjeta BOT).
 * Devuelve una función para soltarlo.
 */
export function watchBotStatus(element, subscribe, onChange = () => {}) {
    let latest = null;

    const paint = () => {
        const view = botStatusView(latest);
        element.dataset.state = view.state;
        element.title = view.title;
        element.querySelector('.bot-status-label').textContent = view.label;
    };

    element.hidden = false;
    paint();

    const unsubscribe = subscribe(
        (data) => { latest = data; paint(); onChange(latest); },
        (error) => { latest = error?.code === 'permission-denied' ? { denied: true } : null; paint(); onChange(latest); }
    );
    // Sin latidos nuevos, el punto igual tiene que pasar a rojo solo.
    const timer = setInterval(paint, 30_000);

    return () => {
        clearInterval(timer);
        unsubscribe();
        element.hidden = true;
    };
}
