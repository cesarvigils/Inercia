import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMove, buildItem, filterItems, inventoryCsv, mustBuy, parseMove } from '../js/inventory-logic.js';

const item = (over) => ({ name: 'Pedal', area: 'repuestos', quantity: 3, minimum: 1, recent: [], ...over });

test('a new item is cleaned and checked', () => {
  const form = { name: ' Volante ', area: 'equipo', quantity: '10', minimum: '', place: ' Bodega ', productId: 'p1' };
  assert.deepEqual(buildItem(form, { isNew: true }).doc, { name: 'Volante', area: 'equipo', minimum: 0, place: 'Bodega', productId: null, quantity: 10 });
  assert.equal(buildItem({ ...form, area: 'venta' }).doc.productId, 'p1');
  assert.ok(!('quantity' in buildItem(form).doc));
  for (const bad of [{ name: ' ' }, { area: 'x' }, { quantity: '1.5' }, { quantity: '' }, { quantity: '-1' }, { minimum: '-2' }]) {
    assert.ok(buildItem({ ...form, ...bad }, { isNew: true }).error);
  }
});

test('moves: in, out, count', () => {
  assert.deepEqual(parseMove({ kind: 'in', amount: '2', reason: 'compra' }, 3), { change: 2, reason: 'compra' });
  assert.deepEqual(parseMove({ kind: 'out', amount: '3', reason: 'uso' }, 3), { change: -3, reason: 'uso' });
  assert.deepEqual(parseMove({ kind: 'count', amount: '0' }, 3), { count: 0, reason: 'conteo' });
  for (const bad of [{ kind: 'out', amount: '4', reason: 'uso' }, { kind: 'in', amount: '0', reason: 'compra' }, { kind: 'in', amount: '1', reason: 'uso' }, { kind: 'count', amount: '3' }, { kind: 'in', amount: '', reason: 'compra' }]) {
    assert.ok(parseMove(bad, 3).error);
  }
});

test('never below 0, and the move says what really changed', () => {
  const next = applyMove(item(), { change: -5, reason: 'venta', at: 'x' });
  assert.deepEqual([next.quantity, next.change, next.recent[0].after], [0, -3, 0]);
  assert.equal(applyMove(item(), { count: 8, reason: 'conteo' }).change, 5);
  let x = item();
  for (let i = 0; i < 30; i += 1) x = { ...x, ...applyMove(x, { change: 1, reason: 'compra' }) };
  assert.deepEqual([x.quantity, x.recent.length], [33, 15]);
});

test('what to buy comes first', () => {
  assert.equal(mustBuy(item({ quantity: 1 })), true);
  assert.equal(mustBuy(item({ quantity: 0, minimum: 0 })), false);
  const list = [item({ name: 'A' }), item({ name: 'Z', quantity: 0 }), item({ name: 'Cloro', area: 'limpieza', place: 'Baño' })];
  assert.deepEqual(filterItems(list).map((x) => x.name), ['Z', 'A', 'Cloro']);
  assert.deepEqual(filterItems(list, { area: 'comprar' }).map((x) => x.name), ['Z']);
  assert.deepEqual(filterItems(list, { text: 'baño' }).map((x) => x.name), ['Cloro']);
  assert.match(inventoryCsv([item({ name: '=1+1' })]), /'=1\+1/);
});
