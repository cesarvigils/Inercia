import assert from "node:assert/strict";
import test from "node:test";
import { MESSAGES, messageError, readMessages, sampleOf } from "../js/bot-messages.js";

test("los mensajes de fábrica se pueden guardar y se ven con datos de ejemplo", () => {
    for (const [key, { text }] of Object.entries(MESSAGES)) {
        assert.equal(messageError(key, text), "", key);
        assert.doesNotMatch(sampleOf(key, text), /\{|undefined/, key);
        assert.match(key, /^\w+$/, "la clave va en una ruta de Firestore");
    }
    assert.match(messageError("approved", "Hola {apellido}"), /no existe/);
    assert.deepEqual(readMessages({ approved: "Hola", nada: "x" }), { approved: "Hola" });
});
