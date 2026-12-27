/*
 * Tarjeta BOT (se abre tocando el punto de estado del menú):
 * estado, QR para vincular, salud de la computadora con gráficos de
 * la última hora, actualizaciones, caídas recientes, mensajes fallidos
 * con REINTENTAR, y los botones MENSAJE DE PRUEBA / PDF DE PRUEBA /
 * ACTUALIZAR / VER LOGS / REINICIAR BOT.
 *
 * Todo sale de settings/botStatus (ya escuchado para el punto) y de
 * las reservas que el panel ya tiene en memoria: abrir la tarjeta no
 * cuesta lecturas. Las órdenes van a la colección botCommands y el
 * bot responde en el mismo documento.
 */

import { botStatusView } from './bot-status.js';
import { failedMessages, formatUptime, healthRows, outageRows, retryUpdate, sparkline, updateSummary } from './bot-panel-logic.js';
import { esc } from './html-safety.js';

const COMMAND_TIMEOUT_MS = 45_000;
const QR_FRESH_MS = 3 * 60 * 1000;

const millis = (value) => {
    if (!value) return null;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.seconds === 'number') return value.seconds * 1000;
    return null;
};

/*
 * deps: { db, fs: { addDoc, collection, deleteField, doc, onSnapshot,
 *   serverTimestamp, updateDoc }, getReservations, today, userEmail,
 *   modal, toast, confirmDialog, withBusy }
 */
export function createBotPanel(deps) {
    const { db, fs } = deps;
    let latest = null;
    const busy = { test: false, testPdf: false, update: false, logs: false, restart: false };
    // Últimas líneas del log que trajo VER LOGS (se muestran en la tarjeta).
    let logs = null;

    const isOpen = () =>
        Boolean(document.querySelector('#modalContent .bot-card')) && !document.querySelector('#modalBackdrop')?.hidden;

    function chart(points, key, label, unit) {
        const line = sparkline(points, key, { width: 220, height: 48, max: 100 });
        return `<div class="bot-chart">
            <span>${esc(label)}</span>
            <strong>${line ? `${esc(Math.round(line.last))}${unit}` : 'N/D'}</strong>
            ${
                line
                    ? `<svg viewBox="0 0 220 48" preserveAspectRatio="none" aria-hidden="true"><path d="${esc(line.path)}"/></svg>`
                    : '<div class="bot-chart-empty">SIN DATOS</div>'
            }
        </div>`;
    }

    function qrSection(data, now) {
        const qrAt = millis(data?.qrAt);
        if (data?.whatsappState !== 'qr' || !data?.qr || !String(data.qr).startsWith('data:image/png;base64,')) return '';
        const stale = !qrAt || now - qrAt > QR_FRESH_MS;

        return `<div class="bot-qr">
            <img src="${esc(data.qr)}" alt="QR para vincular WhatsApp" width="240" height="240">
            <div>
                <h3>VINCULAR WHATSAPP</h3>
                <ol>
                    <li>En el teléfono del negocio abrí WhatsApp.</li>
                    <li>Menú ⋮ → <b>Dispositivos vinculados</b> → <b>Vincular un dispositivo</b>.</li>
                    <li>Escaneá este código. Se renueva solo cada ~20 s.</li>
                </ol>
                ${stale ? '<p class="bot-warning">Este QR puede estar vencido: el bot no mandó uno nuevo hace rato. Revisá que siga encendido.</p>' : ''}
            </div>
        </div>`;
    }

    function failedSection() {
        const items = failedMessages(deps.getReservations(), deps.today());

        if (!items.length) {
            return '<p class="bot-empty">NINGUNO. TODOS LOS MENSAJES SALIERON BIEN.</p>';
        }

        return `<div class="bot-failed">${items
            .map(
                ({ reservation, field, label, error, retryable }) => `<div class="bot-failed-item">
                    <div>
                        <strong>${esc(reservation.code || reservation.id)} · ${esc(label)}</strong>
                        <span>${esc(reservation.customer?.name || 'Sin nombre')} · ${esc(reservation.customer?.phone || reservation.customer?.phoneNumber || 'sin teléfono')}</span>
                        <small>${esc(error)}</small>
                    </div>
                    ${
                        retryable
                            ? `<button type="button" class="mini" data-retry="${esc(reservation.id)}" data-field="${esc(field)}">REINTENTAR</button>`
                            : '<em title="Ya no aplica: la reserva cambió de estado o pasó la hora.">—</em>'
                    }
                </div>`
            )
            .join('')}</div>
        <p class="settings-description">Si el número estaba mal, corregilo con EDITAR en la reserva y después tocá REINTENTAR.</p>`;
    }

    function updateSection(data, now) {
        const summary = updateSummary(data?.update, now);
        if (!summary) {
            return '<p class="bot-empty">EL BOT TODAVÍA NO REPORTÓ (VERSIÓN ANTERIOR A LA 3.4.0, O RECIÉN ARRANCÓ).</p>';
        }
        return `<div class="bot-update" data-tone="${esc(summary.tone)}">
            <strong>${esc(summary.label)}</strong>
            <span>${esc(summary.detail)}</span>
            ${summary.reason ? `<small>${esc(summary.reason)}</small>` : ''}
        </div>`;
    }

    function outageSection(data, now) {
        const rows = outageRows(data?.outages, now);
        if (!rows.length) return '<p class="bot-empty">NINGUNA REGISTRADA.</p>';
        return `<div class="bot-failed bot-outages">${rows
            .map(
                (row) => `<div class="bot-failed-item${row.ongoing ? ' is-ongoing' : ''}">
                    <div>
                        <strong>${esc(row.label)}</strong>
                        <span>${esc(row.when)}</span>
                        <small>${esc(row.detail)}</small>
                    </div>
                </div>`
            )
            .join('')}</div>`;
    }

    function logsSection() {
        if (!logs) return '';
        return `<h3 class="bot-sub">LOG DEL BOT <small>${esc(logs.at)}</small></h3>
            <pre class="bot-logs" tabindex="0">${esc(logs.text)}</pre>
            <div class="actions"><button type="button" class="ghost mini" id="botLogsClose">CERRAR LOG</button></div>`;
    }

    const label = (type, idle) => (busy[type] ? 'ESPERANDO AL BOT...' : idle);

    function render() {
        const now = Date.now();
        const data = latest;
        const view = botStatusView(data, now);
        const stats = data?.stats || {};
        const lastSeen = millis(data?.lastSeen);

        const rows = data && !data.denied
            ? [
                  ['VERSIÓN', data.version ? `v${data.version}` : 'N/D'],
                  ['COMPUTADORA', data.host || 'N/D'],
                  ['ENCENDIDO HACE', formatUptime(millis(data.startedAt), now)],
                  ['ÚLTIMO LATIDO', lastSeen ? new Date(lastSeen).toLocaleTimeString('es-HN', { hour: 'numeric', minute: '2-digit' }) : 'N/D'],
                  ['WHATSAPP', data.whatsapp ? 'Conectado' : 'Desconectado'],
                  ['FIREBASE', data.firebaseLive ? 'En vivo' : 'Sin conexión en vivo'],
                  ['MENSAJES HOY', `${stats.sentToday ?? 0} enviados · ${stats.failedToday ?? 0} fallidos`],
                  ['ÚLTIMO ERROR', stats.lastError || 'Ninguno']
              ]
            : [];

        const history = Array.isArray(data?.history) ? data.history : [];

        return `<div class="bot-card">
            <span class="eyebrow">BOT DE WHATSAPP</span>
            <h2>ESTADO DEL BOT</h2>
            <div class="bot-headline" data-state="${esc(view.state)}"><i></i><div><strong>${esc(view.label)}</strong><span>${esc(view.title)}</span></div></div>
            ${qrSection(data, now)}
            ${rows.length ? `<div class="detail-grid">${rows.map(([k, v]) => `<div class="detail"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join('')}</div>` : ''}
            ${
                data?.health
                    ? `<h3 class="bot-sub">COMPUTADORA</h3>
                       <div class="detail-grid">${healthRows(data.health).map(([k, v]) => `<div class="detail"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join('')}</div>
                       <div class="bot-charts">
                           ${chart(history, 'cpu', 'CPU · ÚLTIMA HORA', '%')}
                           ${chart(history, 'ram', 'RAM · ÚLTIMA HORA', '%')}
                           ${chart(history, 'temp', 'TEMP. CPU · ÚLTIMA HORA', ' °C')}
                       </div>`
                    : ''
            }
            <h3 class="bot-sub">ACTUALIZACIONES</h3>
            ${updateSection(data, now)}
            <h3 class="bot-sub">CAÍDAS RECIENTES</h3>
            ${outageSection(data, now)}
            <h3 class="bot-sub">MENSAJES FALLIDOS</h3>
            ${failedSection()}
            ${logsSection()}
            <div class="actions">
                <button type="button" class="ghost" id="botTestBtn" ${busy.test ? 'disabled' : ''}>${label('test', 'MENSAJE DE PRUEBA')}</button>
                <button type="button" class="ghost" id="botPdfBtn" ${busy.testPdf ? 'disabled' : ''} title="Manda un PDF de ejemplo al LID del admin">${label('testPdf', 'PDF DE PRUEBA')}</button>
                <button type="button" class="ghost" id="botUpdateBtn" ${busy.update ? 'disabled' : ''} title="Revisa GitHub ya y, si hay versión nueva, la instala">${label('update', 'ACTUALIZAR')}</button>
                <button type="button" class="ghost" id="botLogsBtn" ${busy.logs ? 'disabled' : ''}>${label('logs', 'VER LOGS')}</button>
                <button type="button" class="danger" id="botRestartBtn" ${busy.restart ? 'disabled' : ''}>${label('restart', 'REINICIAR BOT')}</button>
            </div>
        </div>`;
    }

    function bind() {
        document.getElementById('botTestBtn')?.addEventListener('click', () => runCommand('test'));
        document.getElementById('botPdfBtn')?.addEventListener('click', () => runCommand('testPdf'));
        document.getElementById('botUpdateBtn')?.addEventListener('click', () => runCommand('update'));
        document.getElementById('botLogsBtn')?.addEventListener('click', async () => {
            const answer = await runCommand('logs', { lines: 200 }, { quiet: true });
            if (answer?.status === 'done' && answer.output) {
                logs = { text: answer.output, at: new Date().toLocaleTimeString('es-HN', { hour: 'numeric', minute: '2-digit' }) };
                refresh();
                document.querySelector('#modalContent .bot-logs')?.scrollTo?.(0, 1e9);
            }
        });
        document.getElementById('botLogsClose')?.addEventListener('click', () => {
            logs = null;
            refresh();
        });
        document.getElementById('botRestartBtn')?.addEventListener('click', async () => {
            const ok = await deps.confirmDialog({
                title: '¿REINICIAR EL BOT?',
                message: 'Cierra WhatsApp y lo vuelve a abrir (unos 30 segundos). No se pierde la sesión ni hay que escanear el QR.',
                confirmLabel: 'REINICIAR',
                danger: true
            });
            if (ok) runCommand('restart');
        });
        document.querySelectorAll('#modalContent [data-retry]').forEach((button) =>
            button.addEventListener('click', () => retry(button))
        );
    }

    function refresh() {
        if (!isOpen()) return;
        const content = document.getElementById('modalContent');
        const scroll = content.parentElement?.scrollTop || 0;
        content.innerHTML = render();
        if (content.parentElement) content.parentElement.scrollTop = scroll;
        bind();
    }

    function open() {
        deps.modal(render());
        bind();
    }

    async function retry(button) {
        const id = button.dataset.retry;
        const { set, remove } = retryUpdate(button.dataset.field);
        const update = { ...set, updatedAt: fs.serverTimestamp() };
        remove.forEach((path) => (update[path] = fs.deleteField()));

        await deps.withBusy(button, 'EN COLA...', () => fs.updateDoc(fs.doc(db, 'reservations', id), update), {
            success: 'Listo: el bot lo vuelve a intentar en unos segundos.',
            error: 'No se pudo reintentar.'
        });
    }

    // Crea la orden y espera la respuesta del bot en el mismo documento.
    // quiet: sin aviso de "listo" (VER LOGS muestra el resultado en la tarjeta).
    async function runCommand(type, extra = {}, { quiet = false } = {}) {
        if (busy[type]) return null;
        busy[type] = true;
        refresh();

        let ref = null;
        let answer = null;
        try {
            ref = await fs.addDoc(fs.collection(db, 'botCommands'), {
                ...extra,
                type,
                status: 'pending',
                createdAt: fs.serverTimestamp(),
                createdBy: deps.userEmail() || ''
            });

            answer = await new Promise((resolve) => {
                let unsubscribe = () => {};
                const timer = setTimeout(() => {
                    unsubscribe();
                    resolve({ status: 'timeout' });
                }, COMMAND_TIMEOUT_MS);

                unsubscribe = fs.onSnapshot(
                    ref,
                    (snapshot) => {
                        const data = snapshot.data();
                        if (data && ['done', 'failed', 'expired', 'cancelled'].includes(data.status)) {
                            clearTimeout(timer);
                            unsubscribe();
                            resolve(data);
                        }
                    },
                    (error) => {
                        clearTimeout(timer);
                        unsubscribe();
                        resolve({ status: 'failed', result: error?.code === 'permission-denied' ? 'Sin permiso: faltan las reglas de botCommands en Firestore.' : 'No se pudo leer la respuesta del bot.' });
                    }
                );
            });

            if (answer.status === 'done') {
                if (!quiet) deps.toast(answer.result || 'Listo.', 'ok', 5000);
            } else if (answer.status === 'timeout') {
                // Que no se ejecute más tarde cuando el bot vuelva (ej. un reinicio sorpresa).
                fs.updateDoc(ref, { status: 'cancelled' }).catch(() => {});
                deps.toast('El bot no respondió en 45 s. ¿Está encendido? La orden se canceló.', 'error');
            } else {
                deps.toast(answer.result || 'El bot no pudo hacerlo.', 'error');
            }
        } catch (error) {
            console.error('[BOT]', error);
            deps.toast(
                error?.code === 'permission-denied'
                    ? 'Sin permiso para mandar órdenes al bot: faltan las reglas de botCommands en Firestore.'
                    : 'No se pudo mandar la orden al bot.',
                'error'
            );
        } finally {
            busy[type] = false;
            refresh();
        }
        return answer;
    }

    return {
        open,
        refresh,
        update(data) {
            latest = data;
            refresh();
        }
    };
}
