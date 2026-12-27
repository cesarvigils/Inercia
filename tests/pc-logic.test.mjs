import assert from "node:assert/strict";
import test from "node:test";
import { bookingLook } from "../js/calendar-logic.js";
import { addRecent, buildPc, buildUpgrade, diskOf, nextUpgrade, pcChanges, pcsCsv, planCsv, planMonths, planTotals, splitInventory } from "../js/pc-logic.js";
import { SHEET_PCS, SHEET_PLAN } from "../js/pc-sheet.js";

test("los totales del plan son los del Sheets", () => {
    const rows = planMonths(SHEET_PCS, SHEET_PLAN);
    const totals = planTotals(rows, SHEET_PLAN);
    assert.equal(SHEET_PCS.length, 9);
    assert.equal(rows.length, 10);
    assert.equal(totals.baseTotal, 59224);
    assert.equal(totals.total, 109538);
    assert.equal(rows.at(-1).running, 109538);
});

test("lo descartado no suma, lo gastado sí, y el tope avisa", () => {
    const pcs = [{ id: "a", name: "A", upgrades: [
        { id: "1", month: "2027-01", part: "GPU", qty: 1, price: 1000, status: "comprado", spent: 900 },
        { id: "2", month: "2027-01", part: "RAM", qty: 2, price: 500, status: "descartado", spent: null },
        { id: "3", month: "2027-02", part: "CPU", qty: 1, price: 100, optional: true, status: "pendiente", spent: null }] }];
    const [jan, feb] = planMonths(pcs, { reserve: 10, cap: 1000 });
    assert.deepEqual([jan.base, jan.total, jan.spent, jan.over, jan.pc], [1000, 1100, 900, 100, "A"]);
    assert.deepEqual([feb.optional, feb.running, feb.spent], [100, 1210, null]);
    assert.equal(nextUpgrade(pcs[0]).id, "3");
    assert.equal(planMonths([], null).length, 0);
});

test("ficha: valida, no repite nombres y anota qué cambió", () => {
    const form = { name: " Standard 8 ", cpu: "Ryzen 5 5500", ram: "16", ghz: "3,6", disk: "256", diskUsed: "250", change: "" };
    const { doc } = buildPc(form);
    assert.deepEqual([doc.name, doc.ram, doc.ghz, doc.vram], ["Standard 8", 16, 3.6, null]);
    assert.match(buildPc(form, [{ name: "standard 8" }]).error, /Ya hay/);
    assert.match(buildPc({ ...form, name: "" }).error, /nombre/);
    assert.match(buildPc({ ...form, ram: "mucha" }).error, /RAM/);
    assert.match(buildPc({ ...form, diskUsed: "300" }).error, /más disco/);
    assert.match(buildPc({ ...form, disk: "" }).error, /cuánto disco/);
    assert.deepEqual(pcChanges({ ...doc, ram: 8 }, doc), ["RAM: 8 GB → 16 GB"]);
    assert.deepEqual(pcChanges(doc, doc), []);
    assert.equal(diskOf(doc).low, true);
    assert.equal(diskOf({ disk: 100, diskUsed: 85 }).low, false);
    assert.equal(diskOf({ disk: null }), null);
    assert.equal(addRecent({ recent: Array(20).fill({}) }, "x", { at: 1 }).length, 15);
});

test("compra: mes, cantidad, precio y link", () => {
    const form = { month: "2027-03", part: "RX 6600", qty: "1", price: "5500", spent: "", status: "pendiente", url: "" };
    assert.equal(buildUpgrade(form).doc.spent, null);
    for (const bad of [{ month: "" }, { month: "2027-13" }, { part: " " }, { qty: "0" }, { qty: "1.5" }, { price: "" }, { price: "-1" }, { spent: "x" }, { status: "raro" }, { url: "javascript:alert(1)" }]) assert.ok(buildUpgrade({ ...form, ...bad }).error, JSON.stringify(bad));
});

test("las PCs y el plan no se mezclan con los artículos", () => {
    const { items, pcs, plan } = splitInventory([{ id: "x", name: "Cable" }, { id: "b", kind: "pc", name: "Standard 10" }, { id: "a", kind: "pc", name: "Standard 2" }, { id: "pc-plan", kind: "plan" }]);
    assert.deepEqual([items.length, pcs.map((x) => x.name), plan.id], [1, ["Standard 2", "Standard 10"], "pc-plan"]);
    assert.equal(planCsv(SHEET_PCS).split("\r\n").length, 34);
    assert.equal(pcsCsv(SHEET_PCS).split("\r\n").length, 10);
});

test("colores del calendario", () => {
    const at = (now, use = null) => ({ today: "2026-12-27", now: now * 60, use });
    const r = { status: "approved", date: "2026-12-27", time: "15:00", duration: 2, payment: { method: "efectivo" }, pricing: { total: 400 } };
    const paid = { ...r, paid: { at: "x", amount: 400 } };
    assert.deepEqual(bookingLook(r, at(14)), { look: "due", owes: true });
    assert.deepEqual(bookingLook(r, at(17)), { look: "done", owes: true });
    assert.deepEqual(bookingLook(paid, at(16)), { look: "paid", owes: false });
    assert.equal(bookingLook(paid, at(17)).look, "done");
    assert.equal(bookingLook(paid, at(18, { endedAt: null })).look, "paid", "el contador sigue corriendo");
    assert.equal(bookingLook(paid, at(16, { endedAt: "x" })).look, "done", "la terminaron antes");
    assert.equal(bookingLook({ ...r, noShow: true }, at(18)).look, "noshow");
    assert.equal(bookingLook({ ...r, status: "pending" }, at(18)).look, "pending");
    assert.equal(bookingLook({ ...paid, date: "2026-12-26" }, at(10)).look, "done");
    assert.equal(bookingLook({ ...paid, date: "2026-12-28" }, at(23)).look, "paid");
});
