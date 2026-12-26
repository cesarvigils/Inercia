# Sitio demo

El mismo sitio con datos inventados, para probar antes de publicar. No toca reservas, cuentas, pagos ni WhatsApp reales: todo queda en el navegador de quien lo abre.

## Abrirlo

- **En Vercel:** cualquier publicación que no sea producción (las "preview" de cada rama) se arma como demo. `inerciahn.com` nunca (`isDemo()` en `vite.config.js`, revisado en `tests/demo.test.mjs`).
- **En una computadora:** `npm run demo`.

Antes las preview usaban los datos reales. Si algún día hace falta una preview con datos reales, se cambia en `isDemo()`.

## Probar

La barra DEMO (abajo a la izquierda) tiene la cuenta de prueba, los códigos y dos botones:

| Qué | Cómo |
|---|---|
| Entrar | `demo@inercia.test` / `demo1234`, o CONTINUAR CON GOOGLE (cuenta inventada sin teléfono, para ver COMPLETÁ TUS DATOS) |
| Reserva gratis | código `GRATIS` |
| Descuento | código `DEMO20` |
| Pagar con tarjeta | SIMULAR PAGO: no se cobra nada |
| Hacer de admin | APROBAR LO PENDIENTE: aprueba transferencias y cambios |
| Empezar de nuevo | EMPEZAR DE CERO |

## Qué no incluye

El panel, el bot y la ventana real de PayPal o de Google. Los horarios ocupados, los tiempos y los eventos son inventados.

## Cómo está hecho

`demo/boot.js` contesta `/api/*` dentro del navegador (`demo/api.js`) y `demo/firebase/` reemplaza a Firebase. Los precios, promociones, horarios y coins salen de `lib/`, igual que en el sitio. Si cambia la respuesta de un endpoint en `api/`, hay que cambiarla también en `demo/api.js`.
