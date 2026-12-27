/*
 * Vista REEMBOLSOS: las reservas pagadas, y devolverles todo o una parte.
 * Por PayPal la devolución se hace desde acá; en efectivo o por
 * transferencia se registra la que ya se hizo. La lógica (saldos,
 * validación y escrituras) está en js/refund-logic.js.
 */

import { esc } from "./html-safety.js";
import { RESERVATION_STATUS_LABELS as RESERVATION_STATUS, fdate, money } from "./format.js";
import { $, $$, fs, logAction, reservationTarget, state, today } from "./panel.js";
import {
    isManualRefund,
    owesRefund,
    parseRefundAmount,
    refundInfo,
    refundLabel,
    refundRows,
    refundStatusLabel,
    refundTotals,
    requestRefund,
    saveManualRefund,
    voidManualRefund
} from "./refund-logic.js";
import { searchReservations } from "./calendar-logic.js";
import { PAYMENT_LABELS, paymentLabel } from "./sales-logic.js";
import { confirmDialog, toast, withBusy } from "./ui.js";

const FIRST_ROWS = 40;

let getUser = () => null;
let lastReservations = [];
let filter = "pending";
let selectedId = null;
let busy = false;

export function setupRefunds({ currentUser }) {
    getUser = currentUser;
    $$("[data-refund-filter]").forEach((button) => (button.onclick = () => setFilter(button.dataset.refundFilter)));
    $("#refundSearch").addEventListener("input", () => renderRefunds(lastReservations));
    $("#refundTable").addEventListener("click", (event) => {
        const button = event.target.closest("[data-refund]");
        if (button) selectRefund(button.dataset.refund);
    });
}

function setFilter(value) {
    filter = value;
    $$("[data-refund-filter]").forEach((x) => x.classList.toggle("active", x.dataset.refundFilter === value));
    renderRefunds(lastReservations);
}

export function selectRefund(id) {
    selectedId = id;
    renderRefundForm();
    $("#refundPanel").scrollIntoView({ block: "nearest" });
}

export function renderRefunds(reservations) {
    lastReservations = reservations || [];
    if (!$("#refundTable")) return;

    const due = refundRows(lastReservations, "due");
    const totals = refundTotals(lastReservations);
    $("#refundMetrics").innerHTML = [
        ["CANCELADAS SIN DEVOLVER", due.length],
        ["DEVUELTO POR PAYPAL", money(totals.paypal)],
        ["DEVUELTO POR TRANSFERENCIA", money(totals.transferencia)],
        ["DEVUELTO EN EFECTIVO", money(totals.efectivo)]
    ]
        .map((x) => `<div class="metric"><span>${x[0]}</span><strong>${esc(x[1])}</strong></div>`)
        .join("");

    const text = $("#refundSearch").value.trim();
    let rows = refundRows(lastReservations, filter);
    if (text.length >= 2) {
        const found = new Set(searchReservations(rows.map((x) => x.reservation), text, { limit: rows.length }).map((r) => r.id));
        rows = rows.filter((x) => found.has(x.reservation.id));
    }
    $("#refundTable").innerHTML = rows.length
        ? rows.slice(0, FIRST_ROWS).map(rowHtml).join("") +
          (rows.length > FIRST_ROWS ? `<tr class="more-row"><td colspan="7">Se ven las últimas ${FIRST_ROWS} de ${rows.length}. Para una más vieja, buscala por nombre o código.</td></tr>` : "")
        : `<tr><td colspan="7" class="refund-empty">NO HAY RESERVAS EN ESTA LISTA</td></tr>`;

    renderRefundForm();
}

function rowHtml({ reservation: r, info }) {
    const status = r.status || "";
    return `<tr class="${owesRefund({ reservation: r, info }) ? "refund-flag" : ""}">
        <td>${esc(fdate(r.date))}</td>
        <td>${esc(r.code || r.id)}</td>
        <td>${esc(r.customer?.name || "N/D")}</td>
        <td><span class="refund-res-${esc(status)}">${esc(RESERVATION_STATUS[status] || status.toUpperCase() || "N/D")}</span></td>
        <td>${esc(refundStatusLabel(info))}<br><small class="refund-method">${esc(paymentLabel(info.method))}</small></td>
        <td>${money(info.totalHNL)}${info.refundedHNL ? `<small>−${money(info.refundedHNL)}</small>` : ""}</td>
        <td>${
            info.refundable
                ? `<button class="mini" data-refund="${esc(r.id)}">REEMBOLSAR</button>`
                : `<button class="mini" data-refund="${esc(r.id)}">VER</button>`
        }</td>
    </tr>`;
}

function renderRefundForm() {
    const panel = $("#refundPanel");
    if (!panel) return;

    const r = lastReservations.find((x) => x.id === selectedId);
    const info = refundInfo(r);
    if (!r || !info) {
        panel.hidden = true;
        panel.innerHTML = "";
        return;
    }
    // No redibujar el formulario mientras el reembolso está en curso: el
    // listener de reservas dispara renderRefunds() apenas el servidor
    // guarda el reembolso, y borraría el mensaje de resultado.
    if (busy) return;

    const history = info.refunds.length
        ? `<ul class="refund-history">${info.refunds
              .map((x) => `<li class="${x.voided ? "voided" : ""}"><b>${money(x.amountHNL)}</b><span>${esc(refundLabel(x))}${x.amountUSD ? ` (USD ${esc(x.amountUSD)})` : ""}${
                  x.status === "PENDING" ? " · pendiente en PayPal" : ""}${x.note ? ` · ${esc(x.note)}` : ""}${x.byEmail ? ` · ${esc(x.byEmail)}` : ""}</span>${
                  isManualRefund(x) && !x.voided ? `<button type="button" class="link-btn" data-void-refund="${esc(x.id)}">QUITAR</button>` : ""}</li>`)
              .join("")}</ul>`
        : "";
    // El que ya está abierto conserva lo que se estaba escribiendo.
    const drawn = $("#refundForm");
    if (drawn?.dataset.key === `${r.id}|${info.refundedHNL}|${info.totalHNL}`) return;

    panel.hidden = false;
    panel.innerHTML = `
        <div class="refund-panel-head">
            <div>
                <span class="eyebrow">RESERVA ${esc(r.code || r.id)}</span>
                <h3>${esc(r.customer?.name || "Cliente")} · ${esc(fdate(r.date))}</h3>
            </div>
            <button class="close" id="refundClose" type="button" aria-label="Cerrar">×</button>
        </div>
        <div class="refund-summary">
            <div><span>PAGÓ</span><strong>${money(info.totalHNL)}</strong><small>${esc(paymentLabel(info.method))}${info.amountUSD ? ` · USD ${esc(info.amountUSD)}` : ""}</small></div>
            <div><span>DEVUELTO</span><strong>${money(info.refundedHNL)}</strong></div>
            <div><span>SALDO</span><strong>${money(info.remainingHNL)}</strong></div>
        </div>
        ${history}
        ${
            info.refundable
                ? `<form id="refundForm" data-key="${esc(`${r.id}|${info.refundedHNL}|${info.totalHNL}`)}">
                    <div class="refund-methods" role="group" aria-label="Cómo se devuelve">${info.methods
                        .map((m) => `<button type="button" class="filter" data-refund-method="${m}">${PAYMENT_LABELS[m]}</button>`)
                        .join("")}</div>
                    <div class="form-row">
                        <label>CUÁNTO (L)<input id="refundAmount" type="number" inputmode="decimal" min="0.01" step="0.01" max="${info.remainingHNL}" value="${info.remainingHNL}"></label>
                        <label data-manual>QUÉ DÍA<input id="refundDate" type="date" value="${today()}" max="${today()}" required></label>
                    </div>
                    <label data-manual>NOTA (OPCIONAL)<input id="refundNote" maxlength="120" autocomplete="off" placeholder="Número de transferencia, motivo…"></label>
                    <p class="refund-note" id="refundHint"></p>
                    <p id="refundMessage" class="refund-message" hidden></p>
                    <button class="danger" type="submit"></button>
                </form>`
                : `<p class="refund-note">Ya se le devolvió todo.</p>`
        }
    `;

    $("#refundClose").onclick = () => {
        selectedId = null;
        renderRefundForm();
    };
    panel.querySelectorAll("[data-void-refund]").forEach((b) => (b.onclick = () => removeRefund(r, b.dataset.voidRefund, b)));

    const form = $("#refundForm");
    if (!form) return;
    let method = info.methods[0];
    const pick = (value) => {
        method = value;
        form.querySelectorAll("[data-refund-method]").forEach((b) => b.classList.toggle("active", b.dataset.refundMethod === value));
        form.querySelectorAll("[data-manual]").forEach((x) => (x.hidden = value === "paypal"));
        $("#refundHint").textContent = {
            paypal: "PayPal se lo devuelve ahora mismo, en USD con la tasa del día del pago.",
            efectivo: "Dale el efectivo y registralo acá. Se resta del cierre de caja de ese día.",
            transferencia: "Hacé la transferencia desde el banco y registrala acá. No toca la caja."
        }[value];
        form.querySelector("[type=submit]").textContent = value === "paypal" ? "REEMBOLSAR POR PAYPAL" : "REGISTRAR REEMBOLSO";
    };
    form.querySelectorAll("[data-refund-method]").forEach((b) => (b.onclick = () => pick(b.dataset.refundMethod)));
    pick(method);
    form.onsubmit = (e) => {
        e.preventDefault();
        submitRefund(r, info, method);
    };
}

async function submitRefund(r, info, method) {
    if (busy) return;
    const message = $("#refundMessage");
    const button = $("#refundForm button[type=submit]");
    const parsed = parseRefundAmount($("#refundAmount").value, info.remainingHNL);
    const show = (text, ok = false) => {
        message.textContent = text;
        message.classList.toggle("ok", ok);
        message.hidden = false;
    };
    if (parsed.error) return show(parsed.error);

    const amount = parsed.amountHNL ?? info.remainingHNL;
    const paypal = method === "paypal";
    const date = $("#refundDate").value;
    const note = $("#refundNote").value.trim();
    const answer = await confirmDialog({
        title: paypal ? "¿REEMBOLSAR POR PAYPAL?" : "¿REGISTRAR EL REEMBOLSO?",
        message: `${money(amount)} a ${r.customer?.name || "el cliente"} (${r.code || r.id}).${paypal ? " No se puede deshacer." : ` ${method === "efectivo" ? "En efectivo" : "Por transferencia"}, el ${fdate(date)}.`}`,
        confirmLabel: paypal ? "REEMBOLSAR" : "REGISTRAR",
        danger: paypal
    });
    if (!answer || busy) return;

    busy = true;
    const label = button.textContent;
    button.disabled = true;
    button.textContent = "GUARDANDO...";
    let text = "";
    try {
        if (paypal) {
            const result = await requestRefund({ user: getUser(), reservationId: r.id, amountHNL: parsed.amountHNL });
            text = `Reembolso ${result.status === "PENDING" ? "enviado (pendiente en PayPal)" : "completado"}: ${money(result.amountHNL ?? amount)}.`;
        } else {
            const payment = await saveManualRefund(fs, { reservationId: r.id, amountHNL: amount, method, date, note, user: state.currentUser, refundId: crypto.randomUUID() });
            keep(r, payment);
            text = `Reembolso registrado: ${money(amount)} ${method === "efectivo" ? "en efectivo" : "por transferencia"}.`;
        }
        logAction("refund", reservationTarget(r), `${money(amount)} · ${paymentLabel(method)}${paypal || !note ? "" : ` · ${note}`}`);
    } catch (error) {
        console.error("[REEMBOLSO]", error);
        show(paypal || error?.userFacing ? error.message : "No se pudo guardar el reembolso.");
        button.disabled = false;
        button.textContent = label;
        return;
    } finally {
        busy = false;
    }
    toast(text, "ok", 6000);
    renderRefunds(lastReservations);
}

/* Las reservas de meses viejos no llegan en vivo: se refleja acá. */
function keep(r, payment) {
    for (const x of new Set([r, lastReservations.find((y) => y.id === r.id)])) if (x) x.payment = payment;
}

async function removeRefund(r, refundId, button) {
    const refund = r.payment.refunds.find((x) => x.id === refundId);
    const answer = await confirmDialog({
        title: "¿QUITAR ESTE REEMBOLSO?",
        message: `${money(refund.amountHNL)} · ${refundLabel(refund)}. Es para uno que se registró por error: queda tachado y ya no cuenta.`,
        confirmLabel: "QUITAR",
        danger: true
    });
    if (!answer) return;
    const ok = await withBusy(button, "...", async () => keep(r, await voidManualRefund(fs, { reservationId: r.id, refundId, user: state.currentUser })), {
        success: "Reembolso quitado.",
        error: "No se pudo quitar."
    });
    if (!ok) return;
    logAction("refundVoid", reservationTarget(r), `${money(refund.amountHNL)} · ${paymentLabel(refund.method)}`);
    renderRefunds(lastReservations);
}
