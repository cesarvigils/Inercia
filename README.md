# Inercia Admin

## Demo

La rama `admin-demo` se publica con datos inventados (`demo/`): no usa la base real. Local: `npm run demo`.
Cuentas: `admin@inercia.test` y `empleado@inercia.test`, clave `demo1234`.

## Gastos

GASTOS usa dos colecciones, `expenses` y `fixedExpenses`. Antes de usarlo con los datos reales hay que
publicar `firestore.rules` en la consola de Firebase.

## Inventario

INVENTARIO usa la colección `inventory` (también necesita las reglas nuevas). Una venta de un producto enlazado
descuenta sola, un gasto puede sumar, y al anularlos se devuelve lo movido.

## Base

Pensado para vivir en `/admin` dentro del mismo repo que tu web actual. Usa el `firebase-config.js` existente del root.

## Autorizar un admin
1. Creá/invitá la cuenta normalmente en Firebase Authentication. El panel NO tiene registro.
2. Copiá su UID.
3. En Firestore creá `adminUsers/{UID}` con:
   - `enabled: true`
   - `role: "admin"`

## Colecciones
- `reservations`: reservas actuales; solo `approved` cuenta como venta.
- `reservationLocks`: se liberan al rechazar.
- `rigs`: name, order, type, pricePerHour, status (`active`, `maintenance`, `disabled`).
- `sales`: ventas manuales; admite efectivo, transferencia y tarjeta.
- `settings/reservations`: precios y restricciones de horario.

## Tests
`npm test` corre la suite con el runner de Node (sin dependencias extra). Cubre el flujo de reservas del panel: crear una reserva manual, el 50% de descuento de los martes, y editar una reserva antes de aprobarla o ya aprobada (incluidas las de PayPal).

La lógica que prueban vive en `js/reservation-logic.js` (cálculos puros) y `js/reservation-writes.js` (las dos escrituras a Firestore, que reciben el SDK por parámetro). `js/admin.js` les pasa Firebase de verdad; los tests, el doble en memoria de `tests/helpers/fake-firestore.mjs`.

## Configuración (precios y horario)
CONFIGURACIÓN guarda en `settings/reservations` con las mismas claves que lee el sitio (`getConfig()` en `api/_lib/reservations.js` de `main`): `prices.{standard,premium}` y `hours` (0 = domingo, `[apertura, cierre]`, `null` = cerrado). Antes guardaba `pricing`/`schedule`, que el sitio nunca leía. El precio por hora de cada rig sale de su tipo en `prices`, igual que en el sitio; el campo `pricePerHour` de los rigs ya no se usa. La lógica está en `js/settings-logic.js`.

## Comprobante
El panel intenta: `payment.receiptUrl`, `payment.proofUrl`, `confirmation.receiptUrl`, `receiptUrl`. Si tu campo real usa otro nombre, ajustá `receipt()` en `js/admin.js`.

## Seguridad
No uses una lista de UIDs solo en frontend. Las reglas incluidas verifican `adminUsers/{uid}`. Integralas con tus reglas actuales en vez de borrar reglas públicas que ya necesite la web principal.

## Indicador del bot de WhatsApp

Abajo en el menú: verde (en línea), amarillo (WhatsApp desconectado), rojo
(sin latido hace más de 5 min). Lo lee de `settings/botStatus`, que el bot
escribe cada 2 minutos. Si dice **BOT: SIN PERMISO**, las reglas publicadas en
Firebase no dejan leer ese documento; agregá esto dentro de
`match /databases/{database}/documents { ... }` en Firestore → Reglas:

```
match /settings/botStatus {
  allow read: if request.auth != null
    && get(/databases/$(database)/documents/adminUsers/$(request.auth.uid)).data.enabled == true;
}
```

## admin.inerciahn.com
Si este folder está dentro del proyecto principal, configurá el dominio `admin.inerciahn.com` en Vercel. Para que el subdominio sirva directamente este panel sin `/admin`, lo más limpio es crear un proyecto Vercel separado usando `admin` como Root Directory.

## Utilización de rigs

Los contadores de RESUMEN y RIGS usan dos colecciones: `sessions` (cada uso, con su inicio y fin reales) y `rigUse` (qué contador tiene cada simulador ahora). Antes de usarlos con los datos reales hay que publicar `firestore.rules`. Empezar uno SIN RESERVA crea una reserva aprobada con `walkIn: true`, para que el sitio no venda ese simulador. Al terminar antes de tiempo se borran los `reservationLocks` que sobran y la reserva guarda `freedFrom`.

## Reembolsos

La vista REEMBOLSOS lista las reservas pagadas (del año en curso, igual que el calendario) y las devuelve todo o en parte. En efectivo o por transferencia solo registra lo que ya se devolvió (`payment.refunds[]` con `method` y `date`; los de efectivo se restan del cierre de caja). Después de una devolución así, el resto ya no se ofrece por PayPal. El de PayPal lo hace `api/paypal/refund.js` del sitio principal (rama `main`), que tiene las credenciales de PayPal: verifica que quien llama esté en `adminUsers` con `enabled: true`, reembolsa el capture en USD con la tasa guardada en la reserva y registra `payment.refundedHNL` y `payment.refunds[]`. `vercel.json` reescribe `/api/paypal/refund` hacia `https://inerciahn.com`, así que el panel lo llama en su mismo dominio. Si el sitio usa otro dominio principal (por ejemplo `www.`), cambiá ese destino. Reembolsar no cambia el estado de la reserva: rechazala aparte si corresponde.
