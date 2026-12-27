/*
 * TODOS LOS TEXTOS QUE MANDA EL BOT, editables desde el panel
 * (CONFIGURACIÓN > MENSAJES DEL BOT).
 *
 * ESTE ARCHIVO ESTÁ IGUAL EN LOS DOS REPOS: lib/messageTemplates.js (bot) y
 * js/bot-messages.js (panel). Si cambia uno, copiarlo al otro.
 *
 * Lo editado se guarda en settings/botConfig.messages { clave: texto }. Lo que
 * no está ahí usa el texto de acá.
 *
 *   {variable}   se reemplaza por el dato.
 *   Un renglón con variables que quedaron todas vacías no se manda (por
 *   ejemplo la reseña, si no hay link).
 */

export const MESSAGE_MAX = 1500;

/* variable -> [qué es, ejemplo] */
export const VARIABLES = {
    nombre: ["Nombre del cliente", "María Hernández"],
    codigo: ["Código de la reserva", "IN-261229-A1B2C3"],
    fecha: ["Fecha", "29/12/2026"],
    dia: ["Día y fecha", "mar 29/12/2026"],
    hora: ["Hora de inicio y fin", "5:00 PM – 7:00 PM"],
    hora_inicio: ["Hora de inicio", "5:00 PM"],
    hora_fin: ["Hora de fin", "7:00 PM"],
    duracion: ["Duración", "2 horas"],
    simuladores: ["Simuladores", "Simulador 1, Premium 1"],
    pago: ["Forma de pago", "Efectivo"],
    total: ["Total", "L 1,200"],
    telefono: ["Teléfono del cliente", "+504 9999-9999"],
    correo: ["Correo del cliente", "cliente@ejemplo.com"],
    cambios: ["Lo que cambió, un renglón por cambio", "Hora: ~3:00 PM – 5:00 PM~ → *5:00 PM – 7:00 PM*"],
    motivo: ["Motivo", "Ese día tenemos un evento privado."],
    link_reservar: ["Link para reservar", "https://inerciahn.com/reservas"],
    link_sitio: ["Link del sitio", "https://inerciahn.com"],
    link_mapa: ["Link del mapa", "https://maps.app.goo.gl/ejemplo"],
    link_resena: ["Link de la reseña de Google", "https://g.page/r/ejemplo"],
    link_panel: ["Link del panel", "https://admin.inerciahn.com"],
    instagram: ["Instagram", "@inercia"],
    direccion: ["Dirección", "Tegucigalpa"],
    horarios: ["Horario de la semana", "Lunes: Cerrado\nMartes a viernes: 2:00 PM – 9:00 PM"],
    horario_hoy: ["Horario de hoy", "2:00 PM – 9:00 PM"],
    precio_standard: ["Precio por hora, Standard", "L 200"],
    precio_premium: ["Precio por hora, Premium", "L 400"],
    cuando: ["Qué día preguntó", "Mañana 30/12/2026"],
    hora_pedida: ["La hora que preguntó", "5:00 PM"],
    horas_libres: ["Horas libres", "2:00 PM, 3:00 PM, 6:00 PM"],
    promos: ["Promos activas, una por renglón", "• Martes: *50% de descuento*"],
    ultimo_dia: ["Último día que se puede reservar", "vie 29/01/2027"],
    espera: ["Cuánto lleva esperando", "45 min"],
    aviso: ["Qué mensaje no salió", "confirmación"],
    lista: ["La lista, un renglón por reserva", "✅ 5:00 PM – 7:00 PM · María Hernández · Premium 1"],
    cuenta: ["Cuántas son", "1 reserva"],
    ingreso: ["Suma en lempiras", "L 1,200"],
    busqueda: ["Lo que se buscó", "maria"],
    dias: ["Días del reporte", "7"],
    desde: ["Desde", "2026-12-20"],
    hasta: ["Hasta", "2026-12-27"],
    estabilidad: ["Caídas del bot", "Sin caidas ni reinicios registrados. Todo estable."],
    version: ["Versión del bot", "v3.6.0"],
    whatsapp: ["Estado de WhatsApp", "✅ conectado"],
    firebase: ["Estado de Firebase", "✅ en vivo"],
    encendido: ["Hace cuánto está encendido", "3 h 20 min"],
    error: ["Último error", "ninguno"],
    enviados: ["Mensajes enviados hoy", "12"],
    fallidos: ["Mensajes fallidos hoy", "0"],
    cpu: ["CPU", "12%"],
    temperatura: ["Temperatura", "48 °C"],
    ram: ["RAM", "6 / 16 GB"],
    vram: ["VRAM", "1 / 4 GB"],
    estado: ["Estado de la reserva", "cancelada"],
    pedido_por: ["Quién lo pidió", "admin@ejemplo.com"]
};

const BOOK = "Reservá aquí 👉 {link_reservar}";
const OTHER_DAYS = "Mirá los días disponibles 👉 {link_reservar}";
const PICK = "Elegí tu simulador 👉 {link_reservar}";
const APPROVE = "Aprobar en el panel 👉 {link_panel}";
const GROUP_LINES = `*{codigo}*
👤 {nombre} · {telefono}
📅 {dia} · {hora} ({duracion})
🎮 {simuladores}
💳 {pago} · *{total}*`;

const BASE = ["nombre", "codigo", "fecha", "dia", "hora", "hora_inicio", "hora_fin", "duracion", "simuladores", "pago", "total"];
const LINKS = ["link_reservar", "link_sitio", "link_mapa", "instagram", "direccion"];
const CUSTOMER = [...BASE, ...LINKS];
const GROUP = [...BASE, "telefono", "correo", "link_panel"];

export const MESSAGE_GROUPS = {
    cliente: "AL CLIENTE, SOBRE SU RESERVA",
    preguntas: "CUANDO EL CLIENTE PREGUNTA",
    grupo: "AL GRUPO DE RESERVAS",
    admin: "COMANDOS DEL ADMIN"
};

/* clave -> { group, title, when, vars, text } */
export const MESSAGES = {
    /* ---------- al cliente ---------- */
    pending: {
        group: "cliente", title: "Reserva recibida", when: "Apenas reserva, mientras espera aprobación.", vars: CUSTOMER,
        text: `Hola *{nombre}*.

*RECIBIMOS TU RESERVA*

Tu solicitud *{codigo}* fue recibida correctamente y está pendiente de aprobación.

*DETALLES DE LA RESERVA*
Código: *{codigo}*
Fecha: {fecha}
Hora: {hora_inicio} - {hora_fin}
Duración: {duracion}
Simulador(es): {simuladores}
Método de pago: {pago}
Total: *{total}*

*ESTADO: PENDIENTE*

Tu reserva todavía no está confirmada. Cuando sea aprobada, te enviaremos automáticamente la confirmación y tu PDF de reserva.`
    },
    approved: { group: "cliente", title: "Reserva confirmada", when: "Al aprobarla. Después va el PDF.", vars: CUSTOMER, text: "Tu reserva *{codigo}* ha sido confirmada." },
    pdfCaption: { group: "cliente", title: "Texto del PDF", when: "Acompaña al PDF de la confirmación.", vars: CUSTOMER, text: "Confirmación de reserva *{codigo}*" },
    reminder: {
        group: "cliente", title: "Recordatorio", when: "Antes de su hora, si reservó desde el día anterior.", vars: CUSTOMER,
        text: `Hola *{nombre}* 👋

Te recordamos tu reserva de *hoy*:

🏁 *{codigo}*
🕒 {hora} ({duracion})
🎮 {simuladores}

Te recomendamos llegar 10 minutos antes.
📍 Cómo llegar: {link_mapa}

¡Te esperamos!`
    },
    updated: {
        group: "cliente", title: "Reserva actualizada", when: "Cuando cambia la fecha, la hora o el simulador.", vars: ["cambios", ...CUSTOMER],
        text: `Hola *{nombre}*.

*TU RESERVA FUE ACTUALIZADA*

Reserva *{codigo}*
{cambios}

Te adjuntamos tu PDF actualizado.`
    },
    pdfCaptionUpdated: { group: "cliente", title: "Texto del PDF actualizado", when: "Acompaña al PDF cuando la reserva cambia.", vars: CUSTOMER, text: "Reserva actualizada *{codigo}*" },
    cancelled: {
        group: "cliente", title: "Reserva cancelada", when: "Al cancelarla en el panel.", vars: CUSTOMER,
        text: `Hola *{nombre}*.

Tu reserva *{codigo}* quedó cancelada:
{dia} · {hora}

Si ya habías pagado o tenés alguna duda, escribinos por acá y te ayudamos.

Para elegir otra fecha 👉 {link_reservar}`
    },
    rejected: {
        group: "cliente", title: "Reserva rechazada", when: "Al rechazarla en el panel.", vars: CUSTOMER,
        text: `Hola *{nombre}*.

No pudimos aprobar tu reserva *{codigo}*:
{dia} · {hora}

Si ya habías pagado o tenés alguna duda, escribinos por acá y te ayudamos.

Para elegir otra fecha 👉 {link_reservar}`
    },
    changeRejected: {
        group: "cliente", title: "Cambio rechazado", when: "Pidió mover su reserva y se rechazó en SOLICITUDES.", vars: ["motivo", ...CUSTOMER],
        text: `Hola *{nombre}*.

No pudimos aprobar el cambio de fecha u hora que pediste.
{motivo}

Tu reserva *{codigo}* sigue igual: {dia} · {hora}

Cualquier cosa, escribinos por acá.`
    },
    cancelRejected: {
        group: "cliente", title: "Cancelación rechazada", when: "Pidió cancelar y se rechazó en SOLICITUDES.", vars: ["motivo", ...CUSTOMER],
        text: `Hola *{nombre}*.

No pudimos aprobar la cancelación que pediste.
{motivo}

Tu reserva *{codigo}* sigue igual: {dia} · {hora}

Cualquier cosa, escribinos por acá.`
    },
    thanks: {
        group: "cliente", title: "Agradecimiento", when: "Después de su sesión.", vars: ["link_resena", ...CUSTOMER],
        text: `¡Gracias por visitarnos, *{nombre}*! 🏎️

Esperamos que lo hayas disfrutado. Si te gustó, etiquetanos en Instagram *{instagram}* 📸

⭐ ¿Nos dejás una reseña en Google? Nos ayuda un montón 👉 {link_resena}

¿Revancha? Reservá tu próxima sesión 👉 {link_reservar}`
    },

    /* ---------- cuando pregunta ---------- */
    hours: { group: "preguntas", title: "Horarios", when: "Pregunta a qué hora abren.", vars: ["horarios", ...LINKS], text: `🕒 *HORARIOS*\n{horarios}\n\n${BOOK}` },
    prices: {
        group: "preguntas", title: "Precios", when: "Pregunta cuánto cuesta.", vars: ["precio_standard", "precio_premium", ...LINKS],
        text: `💰 *PRECIOS* (por hora)\nSimulador Standard: {precio_standard}\nSimulador Premium: {precio_premium}\n\n${BOOK}`
    },
    location: {
        group: "preguntas", title: "Ubicación", when: "Pregunta dónde están.", vars: ["horario_hoy", ...LINKS],
        text: "📍 *UBICACIÓN*\nSimuladores Inercia — {direccion}\n{link_mapa}\n\nHorario de hoy: {horario_hoy}"
    },
    booking: {
        group: "preguntas", title: "Cómo reservar", when: "Pregunta cómo se reserva.", vars: LINKS,
        text: "🏁 *CÓMO RESERVAR*\n1. Entrá a {link_reservar}\n2. Elegí fecha, hora y simuladores\n3. Pagá con transferencia o tarjeta\n\nLa confirmación te llega por acá."
    },
    openYes: { group: "preguntas", title: "¿Abren ese día? Sí", when: "Pregunta si abren un día.", vars: ["cuando", "hora", ...LINKS], text: `🕒 {cuando} abrimos de *{hora}*.\n\n${BOOK}` },
    openFinished: {
        group: "preguntas", title: "¿Abren hoy? Ya cerramos", when: "Pregunta por hoy y ya se cerró.", vars: ["cuando", "hora", ...LINKS],
        text: `🕒 {cuando} abrimos de *{hora}*.\nPor hoy ya cerramos.\n\n${BOOK}`
    },
    openClosed: { group: "preguntas", title: "¿Abren ese día? Cerrado", when: "Pregunta por un día que no se abre.", vars: ["cuando", ...LINKS], text: `🕒 {cuando} estamos *cerrados*.\n\n${OTHER_DAYS}` },
    openBlocked: {
        group: "preguntas", title: "¿Abren ese día? Bloqueado", when: "Pregunta por un día bloqueado en CONFIGURACIÓN.", vars: ["cuando", ...LINKS],
        text: `🕒 {cuando} *no estamos recibiendo reservas*.\n\n${OTHER_DAYS}`
    },
    freeDay: { group: "preguntas", title: "Horas libres de un día", when: "Pregunta si hay espacio.", vars: ["cuando", "horas_libres", ...LINKS], text: `🏁 *{cuando}*\nHoras libres: {horas_libres}.\n\n${PICK}` },
    freeYes: {
        group: "preguntas", title: "Esa hora sí está libre", when: "Pregunta por una hora y hay espacio.", vars: ["cuando", "hora_pedida", "horas_libres", ...LINKS],
        text: `✅ Sí, *{cuando}* a las *{hora_pedida}* hay simuladores libres.\nOtras horas libres: {horas_libres}.\n\n${PICK}`
    },
    freeNo: {
        group: "preguntas", title: "Esa hora no está libre", when: "Pregunta por una hora y no hay.", vars: ["cuando", "hora_pedida", "horas_libres", ...LINKS],
        text: `❌ *{cuando}* a las *{hora_pedida}* no hay disponible.\nOtras horas libres: {horas_libres}.\n\n${PICK}`
    },
    freeFull: { group: "preguntas", title: "Ese día está lleno", when: "Pregunta y ya no queda nada.", vars: ["cuando", ...LINKS], text: `🏁 *{cuando}*\nYa no quedan horas libres ese día.\n\n${PICK}` },
    freeClosed: { group: "preguntas", title: "Ese día está cerrado", when: "Pregunta si hay espacio un día cerrado.", vars: ["cuando", ...LINKS], text: "🏁 *{cuando}* estamos cerrados.\n\nMirá los otros días 👉 {link_reservar}" },
    freeOut: {
        group: "preguntas", title: "Fecha muy lejana", when: "Pregunta por un día que todavía no se puede reservar.", vars: ["ultimo_dia", ...LINKS],
        text: `Todavía no se puede reservar para esa fecha: se reserva hasta el {ultimo_dia}.\n\n${PICK}`
    },
    promos: { group: "preguntas", title: "Promociones", when: "Pregunta por promos o descuentos.", vars: ["promos", ...LINKS], text: "🔥 *PROMOCIONES*\n{promos}\n\nEl descuento se aplica solo al reservar 👉 {link_reservar}" },
    promosNone: { group: "preguntas", title: "Sin promociones", when: "Pregunta y no hay ninguna activa.", vars: LINKS, text: `Por ahora no tenemos promociones activas.\n\n${BOOK}` },
    changeHelp: {
        group: "preguntas", title: "Cómo cambiar o cancelar", when: "Escribe que quiere cancelar o mover su reserva.", vars: LINKS,
        text: "Para cambiar o cancelar tu reserva:\n\n1. Entrá a {link_sitio}\n2. Abrí el menú y tocá *MI CUENTA Y MIS RESERVAS*\n3. Elegí la reserva y pedí el cambio o la cancelación\n\nTe confirmamos por acá cuando lo revisemos."
    },
    noReservation: {
        group: "preguntas", title: "No encontré tu reserva", when: 'Escribe "mi reserva" y no tiene ninguna con ese número.', vars: LINKS,
        text: "No encontré una reserva confirmada próxima con este número. Si reservaste con otro número, escribinos por acá y te ayudamos."
    },

    /* ---------- al grupo ---------- */
    groupNew: { group: "grupo", title: "Reserva nueva", when: "Entra una reserva pendiente.", vars: GROUP, text: `🔔 *NUEVA RESERVA — PENDIENTE*\n\n${GROUP_LINES}\n\n${APPROVE}` },
    groupPaid: { group: "grupo", title: "Reserva pagada", when: "Entra una reserva ya pagada en el sitio.", vars: GROUP, text: `✅ *NUEVA RESERVA — PAGADA*\n\n${GROUP_LINES}\n\nYa quedó aprobada.` },
    groupNudge: {
        group: "grupo", title: "Reserva sin aprobar", when: "Lleva rato pendiente.", vars: ["espera", ...GROUP],
        text: `⏰ *RESERVA SIN APROBAR — hace {espera}*\n\n*{codigo}*\n👤 {nombre}\n📅 {dia} · {hora}\n💳 {pago} · *{total}*\n\n${APPROVE}`
    },
    groupFailed: {
        group: "grupo", title: "No se pudo avisar al cliente", when: "Un mensaje al cliente no salió.", vars: ["aviso", "motivo", ...GROUP],
        text: "⚠️ *NO SE PUDO AVISAR AL CLIENTE*\n\nReserva *{codigo}* ({aviso})\n👤 {nombre} · {telefono}\nMotivo: {motivo}\n\nLlamarle o escribirle manualmente."
    },
    groupBadNumber: {
        group: "grupo", title: "Número sin WhatsApp", when: "El número del cliente no tiene WhatsApp.", vars: GROUP,
        text: "📵 *NÚMERO SIN WHATSAPP*\n\n*{codigo}* · {dia} · {hora}\n👤 {nombre}\n📞 {telefono}\n✉️ {correo}\n\nEl cliente no va a recibir los avisos por WhatsApp. Escribile al correo o llamale para confirmar el número."
    },
    groupNoPhone: {
        group: "grupo", title: "Reserva sin teléfono", when: "La reserva no trae número.", vars: GROUP,
        text: "📵 *RESERVA SIN TELÉFONO*\n\n*{codigo}* · {dia} · {hora}\n👤 {nombre}\n📞 {telefono}\n✉️ {correo}\n\nEl cliente no va a recibir los avisos por WhatsApp. Escribile al correo o llamale para confirmar el número."
    },
    groupTomorrow: { group: "grupo", title: "Resumen de mañana", when: "Cada noche.", vars: ["dia", "lista", "cuenta", "ingreso"], text: "🌙 *RESERVAS DE MAÑANA* — {dia}\n\n{lista}\n\nTotal: {cuenta} · {ingreso}" },
    groupTomorrowEmpty: { group: "grupo", title: "Resumen de mañana, sin reservas", when: "Cada noche, si no hay ninguna.", vars: ["dia"], text: "🌙 *RESERVAS DE MAÑANA* — {dia}\n\nNo hay reservas para mañana." },
    dailyReport: {
        group: "grupo", title: "Reporte del día", when: "Todos los días al mediodía.", vars: ["fecha", "lista", "cuenta", "ingreso"],
        text: "*REPORTE DE RESERVAS - {fecha}*\n\nTotal: *{cuenta}*\n\n{lista}\n\nIngreso confirmado del día (reservas aprobadas): *{ingreso}*"
    },
    dailyReportEmpty: { group: "grupo", title: "Reporte del día, sin reservas", when: "Al mediodía, si no hay ninguna.", vars: ["fecha"], text: "*REPORTE DE RESERVAS - {fecha}*\n\nNo hay reservas registradas para hoy." },
    weeklyReport: {
        group: "grupo", title: "Reporte del bot", when: "Cada semana.", vars: ["dias", "desde", "hasta", "estabilidad", "cuenta", "lista", "ingreso"],
        text: "*REPORTE DEL BOT - ÚLTIMOS {dias} DÍAS*\n({desde} a {hasta})\n\n*ESTABILIDAD*\n{estabilidad}\n\n*RESERVAS DEL PERIODO*\nTotal: *{cuenta}*\n{lista}\nIngreso confirmado (aprobadas): *{ingreso}*"
    },

    /* ---------- comandos ---------- */
    adminToday: { group: "admin", title: "hoy", when: "Reservas de hoy.", vars: ["dia", "lista", "cuenta", "ingreso"], text: "📋 *RESERVAS DE HOY* — {dia}\n\n{lista}\n\nTotal: {cuenta} · {ingreso}" },
    adminTodayEmpty: { group: "admin", title: "hoy, sin reservas", when: "", vars: ["dia"], text: "📋 *RESERVAS DE HOY* — {dia}\n\nNo hay reservas para hoy." },
    adminTomorrow: { group: "admin", title: "mañana", when: "Reservas de mañana.", vars: ["dia", "lista", "cuenta", "ingreso"], text: "📋 *RESERVAS DE MAÑANA* — {dia}\n\n{lista}\n\nTotal: {cuenta} · {ingreso}" },
    adminTomorrowEmpty: { group: "admin", title: "mañana, sin reservas", when: "", vars: ["dia"], text: "📋 *RESERVAS DE MAÑANA* — {dia}\n\nNo hay reservas para mañana." },
    adminWeek: { group: "admin", title: "semana", when: "Los próximos 7 días.", vars: ["lista", "cuenta", "ingreso"], text: "📆 *PRÓXIMOS 7 DÍAS*\n\n{lista}\n\nTotal: {cuenta} · {ingreso}" },
    adminPending: { group: "admin", title: "pendientes", when: "Reservas sin aprobar.", vars: ["lista", "cuenta", "link_panel"], text: `⏳ *PENDIENTES DE APROBAR*\n\n{lista}\n\n{cuenta}\n${APPROVE}` },
    adminPendingEmpty: { group: "admin", title: "pendientes, ninguna", when: "", vars: [], text: "⏳ *PENDIENTES DE APROBAR*\n\nNo hay reservas pendientes. 👌" },
    adminFree: { group: "admin", title: "libres", when: "Simuladores libres.", vars: ["dia", "lista"], text: "🟢 *LIBRES — {dia}*\n\n{lista}" },
    adminFreeClosed: { group: "admin", title: "libres, día cerrado", when: "", vars: ["dia"], text: "🟢 *LIBRES — {dia}*\n\nEse día está cerrado." },
    adminFreeBlocked: { group: "admin", title: "libres, día bloqueado", when: "", vars: ["dia", "motivo"], text: "🟢 *LIBRES — {dia}*\n\nDía bloqueado en el panel.\nMotivo: {motivo}" },
    adminFreeNone: { group: "admin", title: "libres, sin simuladores", when: "", vars: ["dia"], text: "🟢 *LIBRES — {dia}*\n\nNo hay simuladores activos." },
    adminSearch: { group: "admin", title: "buscar", when: "Resultados.", vars: ["busqueda", "lista"], text: "🔎 *BUSCAR:* {busqueda}\n\n{lista}" },
    adminSearchEmpty: {
        group: "admin", title: "buscar, sin resultados", when: "", vars: ["busqueda"],
        text: "🔎 *BUSCAR:* {busqueda}\n\nNo encontré reservas pendientes ni aprobadas con eso. (Con el código exacto también busco las canceladas.)"
    },
    adminSearchHelp: { group: "admin", title: "buscar, sin escribir qué", when: "", vars: [], text: "Escribí *buscar* y un nombre, código, teléfono o correo. Ej: *buscar maria*" },
    adminApproved: { group: "admin", title: "aprobar, listo", when: "", vars: GROUP, text: "✅ Reserva *{codigo}* aprobada ({nombre} · {dia} · {hora}). El bot le manda la confirmación al cliente." },
    adminApproveHelp: { group: "admin", title: "aprobar, sin código", when: "", vars: [], text: "Escribí *aprobar* y el código. Ej: *aprobar IN-261212-AB12CD*" },
    adminNotPending: { group: "admin", title: "aprobar, no está pendiente", when: "", vars: ["codigo", "estado"], text: "La reserva *{codigo}* está {estado}: solo se aprueban las pendientes." },
    adminResent: { group: "admin", title: "reenviar, listo", when: "", vars: ["codigo", "telefono"], text: "📨 Confirmación y PDF de *{codigo}* reenviados.\nA: {telefono}" },
    adminResendHelp: { group: "admin", title: "reenviar, sin código", when: "", vars: [], text: "Escribí *reenviar* y el código. Ej: *reenviar IN-261212-AB12CD*" },
    adminNotApproved: { group: "admin", title: "reenviar, no está aprobada", when: "", vars: ["codigo", "estado"], text: "La reserva *{codigo}* está {estado}: solo se reenvían las aprobadas." },
    adminResendFailed: { group: "admin", title: "reenviar, no salió", when: "", vars: ["codigo", "motivo"], text: "No se pudo reenviar *{codigo}*: {motivo}" },
    adminNotFound: { group: "admin", title: "No existe esa reserva", when: "Al aprobar o reenviar.", vars: ["codigo"], text: "No encontré la reserva *{codigo}*." },
    adminOffline: { group: "admin", title: "WhatsApp desconectado", when: "", vars: [], text: "WhatsApp no está conectado." },
    adminStatus: {
        group: "admin", title: "estado", when: "Salud del bot.",
        vars: ["version", "whatsapp", "firebase", "encendido", "error", "enviados", "fallidos", "cpu", "temperatura", "ram", "vram"],
        text: "🤖 *ESTADO DEL BOT*\nVersión: {version}\nWhatsApp: {whatsapp}\nFirebase: {firebase}\nEncendido hace: {encendido}\nÚltimo error: {error}\nMensajes hoy: {enviados} enviados · {fallidos} fallidos\n\n*COMPUTADORA*\nCPU: {cpu}\nTemp. CPU: {temperatura}\nRAM: {ram}\nVRAM: {vram}"
    },
    adminHelp: {
        group: "admin", title: "ayuda", when: "Lista de comandos.", vars: [],
        text: `🤖 *COMANDOS*

*hoy* — reservas de hoy
*mañana* — reservas de mañana
*semana* — próximos 7 días
*pendientes* — reservas sin aprobar
*libres* — simuladores libres hoy (*libres mañana*)
*buscar* _nombre o código_ — buscar una reserva
*aprobar* _código_ — aprobar una reserva pendiente
*reenviar* _código_ — mandarle otra vez la confirmación y el PDF al cliente
*pdf prueba* — te manda un PDF de ejemplo
*estado* — salud del bot y de la computadora
*ayuda* — esta lista`
    },
    test: {
        group: "admin", title: "Mensaje de prueba", when: "Botón MENSAJE DE PRUEBA del panel.", vars: ["pedido_por"],
        text: "✅ *Mensaje de prueba del bot*\n\nSi te llegó esto, el bot está conectado y enviando mensajes.\n\nPedido desde el panel por {pedido_por}."
    },
    testPdf: { group: "admin", title: "PDF de prueba", when: "Acompaña al PDF de prueba.", vars: [], text: "🧪 PDF de prueba (reserva de ejemplo, no es real)." }
};

const TOKEN = /\{([a-z_]+)\}/g;

/* Un solo pase: un dato que traiga llaves no se vuelve a reemplazar. */
export function fill(text, values = {}) {
    const valueOf = (name) => String(values[name] ?? "").trim();
    return String(text)
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .filter((line) => {
            const names = [...line.matchAll(TOKEN)].map((match) => match[1]);
            return !names.length || names.some(valueOf);
        })
        .map((line) => line.replace(TOKEN, (_, name) => valueOf(name)))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/* Lo guardado en settings/botConfig.messages -> solo lo que se puede usar. */
export function readMessages(raw) {
    const out = {};
    for (const [key, text] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
        if (Object.hasOwn(MESSAGES, key) && typeof text === "string" && text.trim() && !messageError(key, text)) out[key] = text;
    }
    return out;
}

export const textOf = (key, messages = {}) => messages[key] || MESSAGES[key].text;

/* Por qué no se puede guardar ("" si está bien). */
export function messageError(key, text) {
    const value = String(text || "").trim();
    if (!value) return "El mensaje no puede quedar vacío.";
    if (value.length > MESSAGE_MAX) return `Es muy largo: máximo ${MESSAGE_MAX} caracteres.`;
    const unknown = [...value.matchAll(/\{([^{}\n]*)\}/g)].map((match) => match[1]).find((name) => !MESSAGES[key].vars.includes(name));
    return unknown === undefined ? "" : `{${unknown}} no existe en este mensaje.`;
}

/* Cómo se ve con datos de ejemplo. */
export const sampleOf = (key, text) => fill(text, Object.fromEntries(MESSAGES[key].vars.map((name) => [name, VARIABLES[name][1]])));
