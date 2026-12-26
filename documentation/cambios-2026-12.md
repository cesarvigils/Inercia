# Cambios de diciembre 2026

Nada de esto está publicado todavía. El sitio y el bot están en la rama `claude/stoic-turing-3p0w8y` de cada repositorio; el panel espera permiso para subir a `admin`.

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
- Reservar: barra de pasos, entradas animadas, total que cuenta y aviso final con marca. Sin movimiento si el teléfono lo tiene desactivado.
- Solicitar cambio: solo muestra días y horas libres para esa reserva, y el servidor vuelve a revisarlo.
- Entrar con Google. Si falta el nombre o el WhatsApp los pide, y no deja seguir sin completarlos.
- Inicio: precios, horario, martes 50% y título legible en el teléfono.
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
| Inercia Coins en el perfil | `COINS_VISIBLE = true` en `lib/features.js` | Por qué se cambian los coins |
| PDF con fondo blanco | conectar `lib/pdfLight.js` en el bot | Si gusta el diseño |

En la demo los coins sí se ven. Para que se acumulen, además, `settings/coins` tiene que tener `enabled: true`.

## En espera (CEO)

Recuperar clientes que no vuelven, resultados del mes por WhatsApp, repetir reserva, lista de espera, grupos, tarjetas de regalo y fotos de iPhone.

## No incluido

El panel y el bot siguen sin saber que el 24 de diciembre está cerrado; el sitio sí lo sabe.

## Para publicar

1. Panel: subir a `admin`.
2. Sitio: subir a `main`.
3. Bot: sacar una versión nueva.
4. Poner el enlace de reseñas de Google en el panel (configuración del bot).
5. Probar una vez CONTINUAR CON GOOGLE en el sitio real.
