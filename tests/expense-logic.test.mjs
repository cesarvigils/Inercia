import assert from 'node:assert/strict';
import test from 'node:test';
import { cashClosing } from '../js/cash-logic.js';
import {
  buildExpense, buildFixedExpense, dailyMoney, expensesByCategory, expensesCsv, expensesOfMonth,
  expensesTotal, fixedForMonth, fixedPending, monthLabel, profitOf, shiftMonth
} from '../js/expense-logic.js';

const TODAY = '2026-12-27';
const form = { date: TODAY, description: ' Pepsi ', category: 'producto', amount: '120.505', paymentMethod: 'efectivo', fromCash: true };
const x = (over) => ({ id: 'a', date: TODAY, description: 'x', category: 'otros', amount: 100, paymentMethod: 'efectivo', fromCash: true, ...over });

test('a new expense is cleaned and checked', () => {
  const { doc } = buildExpense(form, TODAY);
  assert.equal(doc.description, 'Pepsi');
  assert.equal(doc.amount, 120.51);
  assert.equal(doc.fromCash, true);
  assert.equal(buildExpense({ ...form, paymentMethod: 'tarjeta' }, TODAY).doc.fromCash, false);
  for (const bad of [{ amount: '' }, { amount: 0 }, { amount: -5 }, { amount: 'x' }, { amount: 1e12 }, { description: ' ' }, { date: '' }, { date: '2026-02-31' }, { date: '2026-12-28' }, { category: 'toString' }, { paymentMethod: 'paypal' }]) {
    assert.ok(buildExpense({ ...form, ...bad }, TODAY).error, JSON.stringify(bad));
  }
});

test('voided expenses never count', () => {
  const list = [x(), x({ id: 'b', amount: 0.1 }), x({ id: 'c', amount: 0.2 }), x({ id: 'd', amount: 900, voided: true })];
  assert.equal(expensesTotal(list), 100.3);
  assert.equal(expensesByCategory(list)[0].count, 3);
  assert.equal(expensesCsv(list).split('\r\n').length, 4);
});

test('by category: biggest first, unknown ones go to OTROS', () => {
  const list = expensesByCategory([x({ category: 'renta', amount: 300 }), x({ category: 'raro' }), x({ category: 'otros', amount: 0 })]);
  assert.deepEqual(list.map((c) => [c.category, c.total, c.share]), [['renta', 300, 75], ['otros', 100, 25]]);
});

test('cash closing takes out only what left the till that day', () => {
  const day = (expenses) => cashClosing({ date: TODAY, expenses, sales: [{ id: 's', total: 500, paymentMethod: 'efectivo', createdAt: new Date('2026-12-27T18:00Z') }] });
  assert.equal(day([]).expected, 500);
  const result = day([x(), x({ fromCash: false }), x({ paymentMethod: 'tarjeta' }), x({ date: '2026-12-26' }), x({ voided: true })]);
  assert.equal(result.expensesCash, 100);
  assert.equal(result.expected, 400);
  // Se gastó más de lo que entró: la caja queda en 0 y el resto salió del fondo.
  const over = day([x({ amount: 700 })]);
  assert.deepEqual([over.expected, over.fromFund], [0, 200]);
});

test('months', () => {
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(monthLabel('2026-12'), 'DICIEMBRE 2026');
  assert.deepEqual(expensesOfMonth([x({ date: '2026-12-01' }), x({ date: '2026-11-30' }), x()], '2026-12').map((e) => e.date), [TODAY, '2026-12-01']);
});

test('fixed expenses: paid, late, today, next; the 31st in a short month', () => {
  const f = (id, day) => ({ id, name: id, day, amount: 50 });
  const items = fixedForMonth([f('a', 1), f('b', 5), f('c', 27), f('d', 31)], [x({ fixedId: 'a' }), x({ fixedId: 'b', voided: true }), x({ fixedId: 'c', date: '2026-11-27' })], '2026-12', TODAY);
  assert.deepEqual(items.map((i) => i.state), ['paid', 'late', 'today', 'next']);
  assert.equal(fixedPending(items), 150);
  assert.equal(fixedForMonth([f('d', 31)], [], '2027-02', TODAY)[0].due, '2027-02-28');
  const created = { ...f('n', 3), createdAt: { toDate: () => new Date('2026-12-10T12:00Z') } };
  assert.equal(fixedForMonth([created], [], '2026-11', TODAY).length, 0);
  assert.equal(fixedForMonth([created], [], '2026-12', TODAY).length, 1);
  assert.ok(buildFixedExpense({ name: 'Luz', amount: 10, day: 32, category: 'servicios', paymentMethod: 'efectivo' }).error);
  assert.ok(buildFixedExpense({ name: 'Luz', amount: 10, day: 5, category: 'servicios', paymentMethod: 'efectivo' }).doc);
});

test('profit and the days of the chart', () => {
  assert.deepEqual(profitOf(1000, 250), { profit: 750, margin: 75 });
  assert.deepEqual(profitOf(0, 250), { profit: -250, margin: null });
  const days = dailyMoney([{ day: '2026-12-27', total: 10 }, { day: '2026-12-27', total: 5 }, { day: '2026-11-27', total: 99 }], [x(), x({ voided: true })], '2026-12');
  assert.equal(days.length, 31);
  assert.deepEqual(days[26], { date: TODAY, income: 15, spent: 100, incomeSum: 15, spentSum: 100 });
  assert.deepEqual([days[0].incomeSum, days[30].incomeSum, days[30].spentSum], [0, 15, 100]);
  assert.equal(days.reduce((t, d) => t + d.income, 0), 15);
});

test('formulas cannot run in the CSV', () => {
  assert.match(expensesCsv([x({ description: '=HYPERLINK("x")' })]), /'=HYPERLINK/);
});
