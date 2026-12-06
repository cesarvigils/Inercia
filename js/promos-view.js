/*
 * Vista PROMOS del panel: la lista de promociones (crear, editar, prender /
 * apagar, borrar y ver sus resultados), el interruptor del martes 50% y el
 * simulador "¿cuánto pagaría?".
 *
 * Separada de js/admin.js como REEMBOLSOS: admin.js llama setupPromos() una
 * vez y setPromotions() cada vez que cambia la colección `promotions`. La
 * lógica está en js/promo-logic.js y el precio en js/pricing-engine.js (el
 * mismo motor que cobra el sitio).
 */

import { esc } from "./html-safety.js";
import { bestDeal, dealCandidates, describePromo, normalizePromo, priceBooking } from "./pricing-engine.js";
import {
    DAY_SHORT,
    KIND_LABELS,
    PRESETS,
    STATUS_LABELS,
    buildPromoPayload,
    isLegacyPromo,
    promoFormValues,
    promoResults,
    promoStatus
} from "./promo-logic.js";

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

let deps = null;
let docs = [];
let loadError = null;

const money = (v) => `L ${Number(v || 0).toLocaleString("es-HN", { maximumFractionDigits: 2 })}`;

/*
 * deps: { firestore: { db, collection, doc, addDoc, setDoc, updateDoc,
 *         deleteDoc, getDocs, query, where, serverTimestamp },
 *         getSettings, setSettings(patch), today, modal, closeModal,
 *         confirmDialog, withBusy, toast, log(action, target, details) }
 */
export function setupPromos(options) {
    deps = options;

    $("#newPromoBtn").onclick = () => openPromoForm(null);
    $("#tuesdayToggle").onchange = (event) => toggleTuesday(event.currentTarget);
    $("#simDate").value = deps.today();
    $("#promoSimForm").oninput = renderSimulator;
    $("#promoSimForm").onsubmit = (event) => event.preventDefault();

    $("#promoList").addEventListener("click", (event) => {
        const button = event.target.closest("[data-promo-action]");
        if (!button) return;
        const raw = docs.find((item) => item.id === button.dataset.id);
        if (!raw) return;
        const action = button.dataset.promoAction;
        if (action === "edit") openPromoForm(raw);
        if (action === "stats") showResults(raw, button);
        if (action === "delete") removePromo(raw, button);
    });

    $("#promoList").addEventListener("change", (event) => {
        const input = event.target.closest("[data-promo-toggle]");
        if (!input) return;
        const raw = docs.find((item) => item.id === input.dataset.promoToggle);
        if (raw) togglePromo(raw, input);
    });

    renderPromos();
}

export function setPromotions(list, error = null) {
    docs = list;
    loadError = error;
    renderPromos();
}

/* Las promociones normalizadas, para el resto del panel (precio de reservas). */
export function normalizedPromotions() {
    return docs.map((raw) => normalizePromo(raw, raw.id)).filter(Boolean);
}

export function renderPromos() {
    if (!deps || !$("#promoList")) return;

    $("#tuesdayToggle").checked = deps.getSettings()?.tuesdayPromotion !== false;

    if (loadError) {
        $("#promoList").innerHTML = `<div class="empty-admin">${
            loadError.code === "permission-denied"
                ? "LAS REGLAS DE FIRESTORE TODAVÍA NO DEJAN LEER LAS PROMOCIONES. HAY QUE PUBLICAR LAS REGLAS NUEVAS."
                : "NO SE PUDIERON CARGAR LAS PROMOCIONES."
        }</div>`;
        renderSimulator();
        return;
    }

    const today = deps.today();
    const order = { on: 0, scheduled: 1, off: 2, ended: 3, invalid: 4 };
    const sorted = [...docs].sort(
        (a, b) => order[promoStatus(a, today)] - order[promoStatus(b, today)] || String(a.name || "").localeCompare(String(b.name || ""))
    );

    $("#promoList").innerHTML = sorted.length
        ? sorted.map((raw) => promoCard(raw, today)).join("")
        : '<div class="empty-admin">TODAVÍA NO HAY PROMOCIONES. TOCÁ NUEVA PROMO.</div>';

    renderSimulator();
}

function promoCard(raw, today) {
    const promo = normalizePromo(raw, raw.id);
    const status = promoStatus(raw, today);
    const extras = [
        promo?.code ? `CÓDIGO ${promo.code}` : "",
        promo?.maxUses ? `MÁX. ${promo.maxUses} USOS` : "",
        promo?.maxUsesPerCustomer ? `${promo.maxUsesPerCustomer} POR CLIENTE` : "",
        isLegacyPromo(raw) ? "FORMATO VIEJO (SE ACTUALIZA AL GUARDAR)" : ""
    ].filter(Boolean);

    return `<div class="card promo-card" data-status="${esc(status)}">
        <div class="promo-row">
            <div class="promo-info">
                <strong>${esc(raw.name || "Sin nombre")} <span class="promo-status ${esc(status)}">${STATUS_LABELS[status]}</span></strong>
                <small>${esc(promo ? describePromo(promo) : "Revisá los valores: el sitio la ignora así.")}</small>
                ${extras.length ? `<small class="promo-extras">${esc(extras.join(" · "))}</small>` : ""}
            </div>
            <label class="switch"><input type="checkbox" data-promo-toggle="${esc(raw.id)}" ${raw.active === true ? "checked" : ""} ${promo ? "" : "disabled"} /><span>${raw.active === true ? "ON" : "OFF"}</span></label>
        </div>
        <div class="promo-actions">
            <button class="mini" type="button" data-promo-action="stats" data-id="${esc(raw.id)}">RESULTADOS</button>
            <button class="mini" type="button" data-promo-action="edit" data-id="${esc(raw.id)}">EDITAR</button>
            <button class="mini danger-text" type="button" data-promo-action="delete" data-id="${esc(raw.id)}">BORRAR</button>
        </div>
        <div class="promo-results" data-results="${esc(raw.id)}" hidden></div>
    </div>`;
}

/* ---------------------------- martes ---------------------------- */

async function toggleTuesday(input) {
    const on = input.checked;
    const answer = await deps.confirmDialog({
        title: on ? "¿PRENDER EL MARTES 50%?" : "¿APAGAR EL MARTES 50%?",
        message: on
            ? "Todas las reservas de los martes vuelven a tener 50% de descuento en el sitio y en el panel."
            : "Las reservas nuevas de los martes se cobran normal (o con la mejor promo que aplique). Las ya hechas no cambian.",
        confirmLabel: on ? "PRENDER" : "APAGAR",
        danger: !on
    });
    if (!answer) {
        input.checked = !on;
        return;
    }
    const { db, doc, setDoc, serverTimestamp } = deps.firestore;
    input.disabled = true;
    try {
        await setDoc(doc(db, "settings", "reservations"), { tuesdayPromotion: on, updatedAt: serverTimestamp() }, { merge: true });
        deps.setSettings({ tuesdayPromotion: on });
        deps.toast(on ? "Martes 50% prendido. Ya aplica en el sitio (hasta 1 min)." : "Martes 50% apagado. Ya aplica en el sitio (hasta 1 min).");
        deps.log("settings", { type: "settings", id: "tuesdayPromotion", label: "Martes 50%" }, on ? "Prendido" : "Apagado");
    } catch (error) {
        input.checked = !on;
        deps.toastError(error, "No se pudo cambiar el martes.");
    } finally {
        input.disabled = false;
        renderSimulator();
    }
}

/* ------------------------- prender / apagar ------------------------- */

async function togglePromo(raw, input) {
    const on = input.checked;
    const { db, doc, updateDoc, serverTimestamp } = deps.firestore;
    input.disabled = true;
    try {
        await updateDoc(doc(db, "promotions", raw.id), { active: on, updatedAt: serverTimestamp() });
        deps.toast(`${raw.name || "Promo"}: ${on ? "prendida" : "apagada"}. El sitio la toma en 1 minuto.`);
        deps.log("promoToggle", { type: "promo", id: raw.id, label: raw.name }, on ? "Prendida" : "Apagada");
    } catch (error) {
        input.checked = !on;
        deps.toastError(error, "No se pudo cambiar la promoción.");
    } finally {
        input.disabled = false;
    }
}

/* ------------------------------ borrar ------------------------------ */

async function removePromo(raw, button) {
    const answer = await deps.confirmDialog({
        title: "¿BORRAR PROMOCIÓN?",
        message: `${raw.name || raw.id}. Las reservas que ya la usaron no cambian. Si solo querés pausarla, apagala.`,
        confirmLabel: "BORRAR",
        danger: true
    });
    if (!answer) return;
    const { db, doc, deleteDoc } = deps.firestore;
    const ok = await deps.withBusy(button, "...", () => deleteDoc(doc(db, "promotions", raw.id)), {
        success: "Promoción borrada.",
        error: "No se pudo borrar la promoción."
    });
    if (ok) deps.log("promoDelete", { type: "promo", id: raw.id, label: raw.name });
}

/* ---------------------------- resultados ---------------------------- */

async function showResults(raw, button) {
    const box = document.querySelector(`[data-results="${CSS.escape(raw.id)}"]`);
    if (!box) return;
    if (!box.hidden) {
        box.hidden = true;
        return;
    }
    const { db, collection, getDocs, query, where } = deps.firestore;
    await deps.withBusy(button, "...", async () => {
        const snapshot = await getDocs(query(collection(db, "reservations"), where("pricing.appliedDeal.promoId", "==", raw.id)));
        const results = promoResults(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })));
        box.innerHTML = `
            <div><span>USOS</span><strong>${results.uses}</strong></div>
            <div><span>CLIENTES</span><strong>${results.customers}</strong></div>
            <div><span>DESCONTADO</span><strong>${money(results.discounted)}</strong></div>
            <div><span>COBRADO (APROBADAS)</span><strong>${money(results.revenue)}</strong></div>`;
        box.hidden = false;
    }, { error: "No se pudieron cargar los resultados." });
}

/* ----------------------------- formulario ----------------------------- */

function kindOptions(selected) {
    return Object.entries(KIND_LABELS)
        .map(([value, label]) => `<option value="${value}" ${value === selected ? "selected" : ""}>${label}</option>`)
        .join("");
}

function openPromoForm(raw) {
    const values = raw ? promoFormValues(raw) : { ...promoFormValues({ ...PRESETS.percent, active: true }), name: "" };

    deps.modal(`
        <span class="eyebrow">${raw ? "EDITAR" : "NUEVA"} PROMOCIÓN</span>
        <h2>${raw ? esc(raw.name || "PROMOCIÓN") : "NUEVA PROMO"}</h2>
        ${raw ? "" : `<div class="preset-row">${Object.entries({ percent: "% POR DÍA", price: "PRECIO / H", comboRigs: "2X1 SIMULADORES", comboHours: "4X3 HORAS", happyHour: "HAPPY HOUR" })
            .map(([key, label]) => `<button type="button" class="mini" data-preset="${key}">${label}</button>`)
            .join("")}</div>`}
        <form id="promoForm" class="promo-form">
            <label>NOMBRE (LO VE EL CLIENTE)<input id="pfName" maxlength="60" required autocomplete="off" value="${esc(values.name)}"></label>
            <div class="form-row">
                <label>TIPO<select id="pfKind">${kindOptions(values.kind)}</select></label>
                <label data-for="value"><span id="pfValueLabel">VALOR</span><input id="pfValue" type="number" min="0" step="0.01" value="${esc(values.value)}"></label>
                <label data-for="combo">RESERVA<input id="pfBuy" type="number" min="2" max="20" step="1" value="${esc(values.buy)}"></label>
                <label data-for="combo">PAGA<input id="pfPay" type="number" min="1" max="19" step="1" value="${esc(values.pay)}"></label>
            </div>
            <div>
                <label>DÍAS</label>
                <div class="day-picks">${DAY_SHORT.map(
                    (label, day) => `<label class="day-pick"><input type="checkbox" name="pfDay" value="${day}" ${values.daysOfWeek.includes(day) ? "checked" : ""}><span>${label}</span></label>`
                ).join("")}</div>
            </div>
            <div class="form-row">
                <label>SIMULADORES
                    <select id="pfType">
                        <option value="all" ${values.simulatorType === "all" ? "selected" : ""}>TODOS</option>
                        <option value="standard" ${values.simulatorType === "standard" ? "selected" : ""}>SOLO STANDARD</option>
                        <option value="premium" ${values.simulatorType === "premium" ? "selected" : ""}>SOLO PREMIUM</option>
                    </select>
                </label>
                <label>HORARIO DESDE<input id="pfStartTime" type="time" step="1800" value="${esc(values.startTime)}"></label>
                <label>HASTA<input id="pfEndTime" type="time" step="1800" value="${esc(values.endTime)}"></label>
            </div>
            <div class="form-row">
                <label>FECHA DESDE<input id="pfStartDate" type="date" value="${esc(values.startDate)}"></label>
                <label>FECHA HASTA<input id="pfEndDate" type="date" value="${esc(values.endDate)}"></label>
            </div>
            <div class="form-row">
                <label>CÓDIGO (OPCIONAL)<input id="pfCode" maxlength="20" autocomplete="off" placeholder="Sin código = automática" value="${esc(values.code)}"></label>
                <label>MÁX. USOS<input id="pfMaxUses" type="number" min="1" step="1" placeholder="Sin límite" value="${esc(values.maxUses)}"></label>
                <label>POR CLIENTE<input id="pfMaxPer" type="number" min="1" step="1" placeholder="Sin límite" value="${esc(values.maxUsesPerCustomer)}"></label>
            </div>
            <p class="settings-description">Horario: solo las horas que empiezan dentro (una reserva 15:00–18:00 con happy hour 14:00–16:00 lleva el descuento en la hora de las 15). Con código, la promo no se muestra en el sitio: el cliente la escribe al reservar. Los límites cuentan reservas vivas (canceladas y rechazadas devuelven el uso); el panel no aplica promos con código o con límite en sus reservas nuevas.</p>
            <label class="check"><input id="pfActive" type="checkbox" ${values.active ? "checked" : ""}>ACTIVA</label>
            <p id="pfPreview" class="promo-preview"></p>
            <button type="submit" class="primary">${raw ? "GUARDAR CAMBIOS" : "CREAR PROMO"}</button>
        </form>
    `);

    const read = () => ({
        name: $("#pfName").value,
        kind: $("#pfKind").value,
        value: $("#pfValue").value,
        buy: $("#pfBuy").value,
        pay: $("#pfPay").value,
        daysOfWeek: $$('input[name="pfDay"]:checked').map((input) => Number(input.value)),
        startDate: $("#pfStartDate").value,
        endDate: $("#pfEndDate").value,
        startTime: $("#pfStartTime").value,
        endTime: $("#pfEndTime").value,
        simulatorType: $("#pfType").value,
        code: $("#pfCode").value,
        maxUses: $("#pfMaxUses").value,
        maxUsesPerCustomer: $("#pfMaxPer").value,
        active: $("#pfActive").checked
    });

    const refresh = () => {
        const kind = $("#pfKind").value;
        const combo = kind === "comboRigs" || kind === "comboHours";
        $$('#promoForm [data-for="value"]').forEach((el) => (el.hidden = combo));
        $$('#promoForm [data-for="combo"]').forEach((el) => (el.hidden = !combo));
        $("#pfValueLabel").textContent = { percent: "% DE DESCUENTO", price: "L POR HORA", fixed: "L DE DESCUENTO" }[kind] || "VALOR";
        const result = buildPromoPayload(read(), { others: docs, selfId: raw?.id || null });
        const preview = $("#pfPreview");
        preview.classList.toggle("is-error", Boolean(result.error));
        preview.textContent = result.error || describePromo(normalizePromo({ ...result.doc, active: true }, "preview"));
    };

    const apply = (preset) => {
        const v = promoFormValues({ ...preset, active: true });
        $("#pfName").value = v.name;
        $("#pfKind").value = v.kind;
        $("#pfValue").value = v.value;
        $("#pfBuy").value = v.buy;
        $("#pfPay").value = v.pay;
        $$('input[name="pfDay"]').forEach((input) => (input.checked = v.daysOfWeek.includes(Number(input.value))));
        $("#pfType").value = v.simulatorType;
        $("#pfStartTime").value = v.startTime;
        $("#pfEndTime").value = v.endTime;
        refresh();
    };

    $$("[data-preset]").forEach((button) => (button.onclick = () => apply(PRESETS[button.dataset.preset])));
    $("#promoForm").oninput = refresh;
    refresh();
    $("#pfName").focus();

    $("#promoForm").onsubmit = async (event) => {
        event.preventDefault();
        const result = buildPromoPayload(read(), { others: docs, selfId: raw?.id || null });
        if (result.error) return deps.toast(result.error, "error");

        const { db, collection, doc, addDoc, setDoc, serverTimestamp } = deps.firestore;
        const data = { ...result.doc, updatedAt: serverTimestamp() };
        const ok = await deps.withBusy(
            event.currentTarget.querySelector('button[type="submit"]'),
            "GUARDANDO...",
            () =>
                raw
                    // Documento completo (sin merge): una promo vieja queda
                    // en el formato nuevo, sin sus campos viejos.
                    ? setDoc(doc(db, "promotions", raw.id), { ...data, createdAt: raw.createdAt || serverTimestamp() })
                    : addDoc(collection(db, "promotions"), { ...data, createdAt: serverTimestamp() }),
            { success: raw ? "Promoción guardada. El sitio la toma en 1 minuto." : "Promoción creada. El sitio la toma en 1 minuto.", error: "No se pudo guardar la promoción." }
        );
        if (ok) {
            deps.log(raw ? "promoUpdate" : "promoCreate", { type: "promo", id: raw?.id || null, label: result.doc.name }, describePromo(normalizePromo({ ...result.doc, active: true }, "x")));
            deps.closeModal();
        }
    };
}

/* ----------------------------- simulador ----------------------------- */

function renderSimulator() {
    const box = $("#simResult");
    if (!box || !deps) return;

    const count = (id) => Math.max(0, Math.min(20, Math.floor(Number($(id).value) || 0)));
    const rigs = [
        ...Array.from({ length: count("#simStandard") }, (_, i) => ({ id: `s${i}`, type: "standard" })),
        ...Array.from({ length: count("#simPremium") }, (_, i) => ({ id: `p${i}`, type: "premium" }))
    ];
    const date = $("#simDate").value;
    const time = $("#simTime").value;
    const duration = Math.max(1, Math.floor(Number($("#simDuration").value) || 1));
    const tier = $("#simTier").value;

    if (!rigs.length || !date || !time) {
        box.innerHTML = '<p class="settings-description">Elegí fecha, hora y al menos un simulador.</p>';
        return;
    }

    const input = {
        rigs,
        duration,
        date,
        time,
        prices: deps.prices(),
        promotions: normalizedPromotions(),
        code: $("#simCode").value,
        tuesday: deps.getSettings()?.tuesdayPromotion !== false,
        membership: tier ? { tier, freeHoursLeft: Math.max(0, Math.floor(Number($("#simFree").value) || 0)) } : null
    };
    const { base, candidates } = dealCandidates(input);
    const winner = bestDeal(candidates);
    const pricing = priceBooking(input);

    box.innerHTML = `
        <div class="sim-total"><span>PRECIO NORMAL</span><strong>${money(base)}</strong></div>
        ${candidates.length
            ? `<ul class="sim-candidates">${candidates
                  .map((c) => `<li class="${c === winner ? "is-winner" : ""}"><span>${esc(c.code ? `${c.name} (${c.code})` : c.name)}</span><strong>${c.savings > 0 ? `− ${money(c.savings)}` : "NO APLICA"}</strong></li>`)
                  .join("")}</ul>`
            : '<p class="settings-description">Ninguna oferta aplica ese día.</p>'}
        <div class="sim-total is-final"><span>${winner ? `PAGA (${esc(winner.name.toUpperCase())})` : "PAGA"}</span><strong>${money(pricing.total)}</strong></div>`;
}
