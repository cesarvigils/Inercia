# Promociones, martes y membresías: cómo se arma el precio

Todo el precio sale de `lib/pricing-engine.js`. Lo usan el servidor (que es
el que cobra: `api/_lib/booking-pricing.js`), la página de reservas (vista
previa) y el panel admin (copia idéntica en `js/pricing-engine.js` de la rama
`admin`).

## Regla

**Una sola oferta por reserva: la que más le ahorra al cliente.** Nunca se
suman. Las candidatas, en orden de preferencia si empatan:

1. **Martes 50%**: regla fija. `settings/reservations.tuesdayPromotion = false`
   la apaga (el panel tiene el interruptor en PROMOS).
2. **Promociones** activas de la colección `promotions` que apliquen ese día,
   a esa hora y a esos simuladores. Las que tienen código solo cuentan si el
   cliente escribió ese código.
3. **Membresía** (descuento + horas gratis, `lib/membership-perks.js`). Si no
   gana, no se gastan horas gratis.

El recargo por reservar tarde (`lateBooking`) se suma después.

La reserva guarda la oferta que ganó en `pricing.appliedDeal`:
`{ kind: 'tuesday' | 'promo' | 'membership', promoId, name, code, savings }`,
y su id en `promotionIds`.

## Documento `promotions/{id}`

| Campo | |
| --- | --- |
| `name` | Lo que ve el cliente. |
| `active` | `true` para que corra. |
| `kind` | `percent`, `price`, `fixed`, `comboRigs`, `comboHours`. |
| `value` | % (percent), L por hora (price) o L de descuento (fixed). |
| `buy`, `pay` | Combos: reservás `buy`, pagás `pay` (2x1 = 2 y 1; 4x3 = 4 y 3). |
| `daysOfWeek` | `[0..6]` (0 domingo). Vacío = todos. |
| `startDate`, `endDate` | `YYYY-MM-DD`, inclusive. Opcionales. |
| `startTime`, `endTime` | `HH:MM`: solo las horas que EMPIEZAN dentro (happy hour). |
| `simulatorTypes` | `['standard']` o `['premium']`. Vacío = los dos. |
| `code` | Opcional. Con código no se muestra en el sitio. |
| `maxUses`, `maxUsesPerCustomer` | Límites de uso (reservas vivas con esa promo). |

Tipos:

- `percent`: `value`% de las horas que aplican.
- `price`: cada hora que aplica cuesta `value` (si es menos que el normal).
- `fixed`: `value` lempiras de descuento, una vez por reserva.
- `comboRigs`: por cada hora, en grupos de `buy` simuladores, los
  `buy - pay` más baratos van gratis.
- `comboHours`: por simulador, cada `buy` horas, `buy - pay` gratis.

También se leen los formatos viejos:
`{ type: 'percent' | 'fixed', value, daysOfWeek, simulatorTypes }` y el del
panel viejo (`promotions/martes-50`):
`{ dayOfWeek: "2", appliesTo, discountType: 'percentage', discountValue: "50" }`.

## Usos y límites

Un uso es una reserva con `pricing.appliedDeal.promoId` igual al id de la
promo que sigue viva (no cancelada, rechazada ni vencida; un pago PayPal sin
terminar cuenta hasta que vence). El servidor vuelve a contar dentro de la
transacción de la reserva, así que dos reservas a la vez no pasan el límite.

## Membresía dada a mano (panel)

`memberships/{uid}` con `source: 'manual'`, `tier` (`Gold` | `Platino` |
`Zafiro`), `status: 'ACTIVE'` (o `'REVOKED'`), `paidThrough` (ISO), `grantedBy`,
`grantedAt`, `note`. Vale hasta `paidThrough`. No se renueva ni se cancela en
PayPal; si el cliente se suscribe por PayPal, la suscripción la reemplaza. El
panel nunca la escribe encima de una membresía de PayPal activa.
