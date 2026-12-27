/*
 * Cambios de cantidad del INVENTARIO. Siempre en una transacción: dos
 * personas a la vez no se pisan, y una venta o un gasto se guardan junto
 * con lo que mueven, o no se guarda nada.
 */
import { applyMove } from './inventory-logic.js';
import { fs, state } from './panel.js';

/*
 * extra(tx, stock) escribe lo que va junto. stock = { itemId, change } con lo
 * que de verdad se movió, o null si el artículo ya no existe.
 */
export function moveStock(itemId, move, extra = () => {}) {
    return fs.runTransaction(fs.db, async (tx) => {
        const ref = fs.doc(fs.db, 'inventory', itemId);
        const snap = await tx.get(ref);
        if (!snap.exists()) {
            extra(tx, null);
            return null;
        }
        const next = applyMove(snap.data(), { ...move, by: state.currentUser.email || null, at: new Date().toISOString() });
        extra(tx, { itemId, change: next.change });
        tx.update(ref, { quantity: next.quantity, recent: next.recent, updatedAt: fs.serverTimestamp() });
        return next;
    });
}

export const itemOfProduct = (productId) => (productId && state.inventory.find((x) => x.productId === productId)) || null;

/* Guarda una venta o un gasto nuevo y mueve el artículo, si hay uno. */
export function addWithStock(name, doc, itemId, move) {
    const ref = fs.doc(fs.collection(fs.db, name));
    if (!itemId) return fs.setDoc(ref, doc);
    return moveStock(itemId, move, (tx, stock) => tx.set(ref, stock ? { ...doc, stock } : doc));
}

/* ANULAR: además devuelve al inventario lo que ese registro movió. */
export function voidWithStock(name, record, fields, note) {
    const ref = fs.doc(fs.db, name, record.id);
    if (!record.stock?.change) return fs.updateDoc(ref, fields);
    return moveStock(record.stock.itemId, { change: -record.stock.change, reason: 'anulada', note }, (tx) => tx.update(ref, fields));
}
