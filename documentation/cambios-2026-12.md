# Cambios de diciembre 2026

Nada de esto está publicado todavía. El sitio y el bot están en la rama `claude/dev` de cada repositorio y la demo en la rama `demo`; el panel espera permiso para subir a `admin`.

## Arreglos

| Dónde | Qué pasaba | Ahora |
|---|---|---|
| Sitio | Una reserva de L 0 (código del 100%) no se podía confirmar | Dice que no tiene costo y se confirma |
| Sitio | Contacto no cargaba su letra (Poppins) | La carga |
| Bot | No avisaba si una reserva se rechazaba o cancelaba | Le escribe al cliente. También si se rechaza un pedido de cambio |
| Bot | Un mensaje podía quedar trabado sin enviarse | Lo recupera solo |
| Bot | El grupo no se enteraba de reservas pagadas con tarjeta | Le llega el aviso |
| Bot | PDF: lista de simuladores cortada, decía "paypal", mostraba el teléfono | Lista completa, "Tarjeta", sin teléfono |
| Panel | Quien no llegaba y debía pagar en el local contaba como ingreso | No cuenta |

## Nuevo

**Sitio**
- Reservar: barra de pasos (vertical en la computadora, arriba en el teléfono) que avanza al bajar y espera en el paso que falta y el volante da una vuelta al elegir el simulador. Sin movimiento si el teléfono lo tiene desactivado.
- La fecha va primero, después la duración (control deslizante de 1 a 8 horas que sigue al dedo) y la hora.
- La hora se elige en un reloj (`js/hour-dial.js`): se toca el número o se arrastra el arco naranja, que es lo que dura la reserva; lo rayado está ocupado. Tocar una hora que no se puede dice por qué, y sin fecha señala el calendario.
- La página ya no baja sola al elegir la hora.
- Al reservar se abre la página de la reserva, `/reserva?codigo=…` (`reserva.html`, `js/reserva.js`), en vez de un aviso encima. Se puede recargar o abrir después: muestra el estado al día y solo la ve quien reservó. Lleva la foto del tipo de simulador reservado (premium si hay de los dos) y, de fondo, las líneas de luz del local (`public/media/wall-lines.svg`). Al llegar de reservar corren las luces de salida, el check y la luz de las líneas (`js/booking-motion.js`; nada se mueve si el teléfono pide menos movimiento). Tiene cuenta regresiva (`js/booking-countdown.js`), en qué va la reserva (pregunta cada 30 segundos mientras espera aprobación) y una invitación por WhatsApp o como imagen para historias, sin código ni precio (`js/booking-story.js`).
- El arco de la hora y el control de la duración se frenan donde la reserva ya no cabe (otra reserva, un bloqueo o el cierre) y dicen por qué. El servidor manda cuánto cabe desde cada hora (`maxHours` en `api/reservations/calendar.js`).
- Los pasos se marcan en orden aunque se llenen al revés; si un simulador elegido está ocupado a esa hora, lo dice ahí mismo, y bajo el botón final dice qué falta.
- Las horas se actualizan solas si una reserva falla o si la página quedó abierta un rato, y avisa cuando la hora elegida ya no alcanza.
- Cada simulador muestra su volante: G29 en Standard, Fanatec en Premium.
- Títulos de las pestañas cortos: Simuladores Inercia, Reservar, Resultados, Contacto.
- Solicitar cambio: solo muestra días y horas libres para esa reserva, y el servidor vuelve a revisarlo.
- Entrar con Google. Si falta el nombre o el WhatsApp los pide, y no deja seguir sin completarlos.
- Inicio: título legible en el teléfono.
- Página 404 propia.
- Perfil: se quitó RESULTADOS DE CARRERA, que siempre estaba vacío.
- Estadísticas de visitas (Vercel): páginas y pasos de la reserva, sin datos personales.
- Sitio demo: ver `demo.md`.

**Bot**
- Entiende más formas de pedir cancelar o cambiar.
- Contesta horarios libres, si está abierto, promociones, precios y cómo reservar, con datos del sitio.
- Pide una reseña de Google después de la sesión. Necesita el enlace.

**Panel**
- Se usa bien en el teléfono.
- Marcar reservas como pagadas, y cierre de caja del día en VENTAS.
- Campo para el enlace de reseñas.

## Hecho pero apagado

| Qué | Cómo se enciende | Falta decidir |
|---|---|---|
| PDF con fondo blanco | conectar `lib/pdfLight.js` en el bot | Si gusta el diseño |

## En espera (CEO)

Recuperar clientes que no vuelven, resultados del mes por WhatsApp, repetir reserva, lista de espera, grupos, tarjetas de regalo y fotos de iPhone.

## No incluido

Inercia Coins en el perfil: se probó en la demo y se quitó por ahora.

El panel y el bot siguen sin saber que el 24 de diciembre está cerrado; el sitio sí lo sabe.

## Para publicar

1. Panel: subir a `admin`.
2. Sitio: subir a `main`.
3. Bot: sacar una versión nueva.
4. Poner el enlace de reseñas de Google en el panel (configuración del bot).
5. Probar una vez CONTINUAR CON GOOGLE en el sitio real.
