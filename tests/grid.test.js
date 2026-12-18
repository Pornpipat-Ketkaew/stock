'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core/core.js');

function data() {
  const d = C.createEmptyData();
  d.products = [{ id: 'p1', code: 'SR 9952-K', cost: 250 }, { id: 'p2', code: 'S 9879', cost: 300 }, { id: 'p3', code: 'S 9809 XL', cost: 300 }];
  d.entries = [{ id: 'o1', seq: 1, date: '2026-06-01', productId: 'p1', type: 'open', qty: 15, po: '', invoice: '', note: '', orderId: '' }];
  d.nextSeq = 2;
  return d;
}

test('user workflow: opening 15, receive 300 right after, sales 24+123+100 -> never negative, ends 68', () => {
  let d = data();
  const add = row => {
    const r = C.rowToEntry(d, row);
    assert.ok(r.ok, JSON.stringify(r.errors));
    d = C.upsertEntry(d, r.entry);
  };
  add({ type: 'in', date: '1-6-69', code: 'sr 9952-k', qty: '300' });
  add({ type: 'out', date: '3-6-69', code: 'SR 9952-K', invoice: '76/38', qty: '24' });
  add({ type: 'out', date: '15-6-69', code: 'SR 9952-K', invoice: '76/41', qty: '123' });
  add({ type: 'out', date: '28-6-69', code: 'SR 9952-K', invoice: '76/50', qty: '100' });
  const bal = C.computeBalances(d.entries);
  assert.deepEqual(C.sortEntries(d.entries).map(e => bal.get(e.id)), [15, 315, 291, 168, 68]);
  assert.deepEqual(C.findNegatives(d.entries), []);
  assert.equal(new Set(d.entries.map(e => e.seq)).size, 5);
  assert.equal(d.nextSeq, 6);
});

test('rowToEntry reports errors per cell and unknown product codes', () => {
  const d = data();
  const r = C.rowToEntry(d, { type: 'out', date: '31-2-69', code: 'X 1', qty: 'abc' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.date && r.errors.code && r.errors.qty);
  assert.equal(r.unknownCode, 'X 1');
  assert.ok(C.rowToEntry(d, { type: 'out', date: '1-6-69', code: 'S 9879', qty: '0' }).errors.qty);
  assert.ok(C.rowToEntry(d, { type: 'out', date: '1-6-69', code: 'S 9879', qty: '' }).errors.qty);
  assert.ok(C.rowToEntry(d, { type: 'open', date: '1-6-69', code: 'S 9879', qty: '0' }).ok);
  // sale rows never keep a PO number, receipts never keep an invoice
  const s = C.rowToEntry(d, { type: 'out', date: '1-6-69', code: 'S 9879', qty: '1', po: 'SH1', invoice: '9/9' });
  assert.equal(s.entry.po, '');
  assert.equal(s.entry.invoice, '9/9');
});

test('editing keeps id and seq (position in the same day)', () => {
  let d = data();
  const r = C.rowToEntry(d, { id: 'o1', type: 'open', date: '1-6-69', code: 'SR 9952-K', qty: '20' });
  d = C.upsertEntry(d, r.entry);
  assert.equal(d.entries.length, 1);
  assert.equal(d.entries[0].seq, 1);
  assert.equal(d.entries[0].qty, 20);
  assert.equal(C.removeEntry(d, 'o1').entries.length, 0);
});

test('parseDateLoose: day or day-month shortcuts use the row month/year', () => {
  assert.equal(C.parseDateLoose('5', '2026-06-01').iso, '2026-06-05');
  assert.equal(C.parseDateLoose('5-7', '2026-06-01').iso, '2026-07-05');
  assert.equal(C.parseDateLoose('5-1-70', '2026-06-01').iso, '2027-01-05');
  assert.equal(C.parseDateLoose('31', '2026-06-01').ok, false);
  assert.equal(C.parseDateLoose('1-13', '2026-06-01').ok, false);
});

test('entryFlags: negative balance, duplicate invoice (same product), future date', () => {
  let d = data();
  for (const row of [
    { type: 'out', date: '2-6-69', code: 'SR 9952-K', invoice: '1/1', qty: '10' },
    { type: 'out', date: '3-6-69', code: 'SR 9952-K', invoice: '1/1', qty: '10' },
    { type: 'out', date: '3-6-69', code: 'S 9879', invoice: '1/1', qty: '1' },
    { type: 'in', date: '1-1-70', code: 'S 9879', qty: '1' }
  ]) d = C.upsertEntry(d, C.rowToEntry(d, row).entry);
  const f = C.entryFlags(d, '2026-12-18');
  const byRow = C.sortEntries(d.entries).map(e => f.get(e.id) || {});
  assert.deepEqual(byRow, [{}, { dupInvoice: true }, { neg: true, dupInvoice: true }, { neg: true }, { future: true }]);
});

test('stockAlerts groups negative / zero / low (<= level)', () => {
  let d = data();
  d = C.upsertEntry(d, C.rowToEntry(d, { type: 'out', date: '2-6-69', code: 'SR 9952-K', qty: '7' }).entry);
  d = C.upsertEntry(d, C.rowToEntry(d, { type: 'out', date: '2-6-69', code: 'S 9879', qty: '1' }).entry);
  const a = C.stockAlerts(d, 10);
  assert.deepEqual(a.negative.map(x => x.code), ['S 9879']);
  assert.deepEqual(a.zero.map(x => x.code), ['S 9809 XL']);
  assert.deepEqual(a.low.map(x => [x.code, x.qty]), [['SR 9952-K', 8]]);
});

test('searchProducts ignores spaces, dashes and case; prefix first', () => {
  const d = data();
  assert.deepEqual(C.searchProducts(d, 's98').map(p => p.code), ['S 9879', 'S 9809 XL']);
  assert.deepEqual(C.searchProducts(d, '9952k').map(p => p.code), ['SR 9952-K']);
  assert.deepEqual(C.searchProducts(d, 'xl').map(p => p.code), ['S 9809 XL']);
  assert.equal(C.searchProducts(d, '').length, 3);
});

test('nextEditable skips read-only columns', () => {
  const ed = [true, true, false, true, true, false, false];
  assert.equal(C.nextEditable(ed, 1, 1), 3);
  assert.equal(C.nextEditable(ed, 4, 1), -1);
  assert.equal(C.nextEditable(ed, 3, -1), 1);
});

test('history: undo/redo, new action clears redo, limit', () => {
  const h = C.createHistory(2);
  h.push('a'); h.push('b'); h.push('c');
  assert.equal(h.undo('d'), 'c');
  assert.equal(h.undo('c'), 'b');
  assert.equal(h.undo('b'), null);
  assert.equal(h.redo('b'), 'c');
  h.push('x');
  assert.equal(h.canRedo, false);
});

test('months and labels', () => {
  let d = data();
  d = C.upsertEntry(d, C.rowToEntry(d, { type: 'in', date: '1-7-69', code: 'S 9879', qty: '1' }).entry);
  assert.deepEqual(C.monthsInData(d), ['2026-07', '2026-06']);
  assert.equal(C.monthLabel('2026-06'), 'มิถุนายน 2569');
});

test('codes sort by family (named, S, S XL, SR, SRG) then number, as on the 31-12-68 sheet', () => {
  const codes = ['SR 9998', 'S 9853 NEW', 'SRG 9001', 'FXZ 360 R', 'ALPHARD-30', 'S 9809 XL', 'S 9842-KK', 'SR 9952', 'VIOS 2014', 'S 9952', 'S 9842',
    'S 9804-2K', 'S 9842-K', 'S 9804', 'S 9853-K', 'S 9853', 'S 9815 XL', 'หัวเก๋ง HINO R', 'S 9810 XL', 'CX-5', 'SR 9952-K', 'S 9801'];
  assert.deepEqual(codes.slice().sort(C.compareCodes), [
    'ALPHARD-30', 'CX-5', 'VIOS 2014', 'หัวเก๋ง HINO R',
    'FXZ 360 R',
    'S 9801', 'S 9804', 'S 9804-2K', 'S 9842', 'S 9842-K', 'S 9842-KK', 'S 9853', 'S 9853-K', 'S 9853 NEW', 'S 9952',
    'S 9809 XL', 'S 9810 XL', 'S 9815 XL',
    'SR 9952', 'SR 9952-K', 'SR 9998',
    'SRG 9001'
  ]);
  assert.equal(C.codeGroup('S 9809 XL'), 'S XL');
  assert.equal(C.codeGroup('sr9952-k'), 'SR');
  assert.equal(C.codeGroup('MIRAGE'), '');
});

test('groupSummary: families with subtotals that add up to the grand total', () => {
  const d = C.createEmptyData();
  const add = (id, code, cost, qty) => {
    d.products.push({ id, code, cost });
    d.entries.push({ id: 'e' + id, seq: d.entries.length + 1, date: '2025-12-31', productId: id, type: 'open', qty, po: '', invoice: '', note: '', orderId: '' });
  };
  add('a', 'MIRAGE', 550, 4); add('b', 'S 9801', 250, 2); add('c', 'S 9804', 250, 12); add('d', 'S 9809 XL', 300, 10); add('e', 'SR 9952', 250, 1);
  const sum = C.yearSummary(d, 2568);
  const g = C.groupSummary(sum);
  assert.deepEqual(g.map(x => [x.group, x.rows.length, x.totalQty, x.totalValue]), [['', 1, 4, 2200], ['S', 2, 14, 3500], ['S XL', 1, 10, 3000], ['SR', 1, 1, 250]]);
  assert.equal(g.reduce((s, x) => s + x.totalValue, 0), sum.totalValue);
  assert.equal(g.reduce((s, x) => s + x.totalQty, 0), sum.totalQty);
});
