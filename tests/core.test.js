'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/core/core.js');

function sample() {
  const d = C.createEmptyData();
  d.products = [{ id: 'p1', code: 'S 9879', cost: 250 }, { id: 'p2', code: 'S 9809 XL', cost: 300 }];
  let seq = 1;
  const add = (date, productId, type, qty, extra) =>
    d.entries.push(Object.assign({ id: 'e' + seq, seq: seq++, date, productId, type, qty, po: '', invoice: '', note: '', orderId: '' }, extra));
  add('2025-12-31', 'p1', 'open', 15);
  add('2026-01-05', 'p1', 'out', 24, { invoice: '76/38' });
  add('2026-01-03', 'p1', 'in', 200, { po: 'SH001' });
  add('2026-01-10', 'p1', 'out', 16, { invoice: '76/39' });
  add('2025-12-31', 'p2', 'open', 10);
  add('2027-02-01', 'p2', 'out', 4, { invoice: '1/1' });
  d.nextSeq = seq;
  return d;
}

test('parseDate: Thai BE 2-digit, 4-digit BE and CE, separators', () => {
  assert.equal(C.parseDate('5-1-69').iso, '2026-01-05');
  assert.equal(C.parseDate('05/01/2569').iso, '2026-01-05');
  assert.equal(C.parseDate('5.1.2026').iso, '2026-01-05');
  assert.equal(C.parseDate(' 31-12-68 ').iso, '2025-12-31');
  assert.equal(C.parseDate('29-2-67').iso, '2024-02-29'); // leap year 2024
});

test('parseDate rejects impossible dates and junk', () => {
  for (const s of ['', '30-2-69', '29-2-69', '32-1-69', '1-13-69', 'abc', '1-1-6', '1-1']) {
    assert.equal(C.parseDate(s).ok, false, s);
  }
});

test('formatDate round-trips', () => {
  assert.equal(C.formatDate('2026-01-05'), '5-1-69');
  assert.equal(C.formatDate('2025-12-31'), '31-12-68');
  assert.equal(C.formatDateLong('2026-12-31'), '31 ธันวาคม 2569');
  assert.equal(C.formatDate(C.parseDate('19-5-69').iso), '19-5-69');
});

test('running balance is per product and in date order (not entry order)', () => {
  const d = sample();
  const b = C.computeBalances(d.entries);
  assert.equal(b.get('e1'), 15);
  assert.equal(b.get('e3'), 215); // receipt dated 3 Jan comes before 5 Jan sale
  assert.equal(b.get('e2'), 191);
  assert.equal(b.get('e4'), 175);
  assert.equal(b.get('e5'), 10);
  assert.equal(b.get('e6'), 6);
});

test('same-day ordering: opening balance first, then entry order', () => {
  const es = [
    { id: 'a', seq: 5, date: '2026-01-01', productId: 'p', type: 'out', qty: 5 },
    { id: 'b', seq: 9, date: '2026-01-01', productId: 'p', type: 'open', qty: 10 },
    { id: 'c', seq: 7, date: '2026-01-01', productId: 'p', type: 'in', qty: 1 }
  ];
  assert.deepEqual(C.sortEntries(es).map(e => e.id), ['b', 'a', 'c']);
  assert.deepEqual(C.findNegatives(es), []);
});

test('year summary: stock as of 31 Dec of BE year with value', () => {
  const d = sample();
  const y68 = C.yearSummary(d, 2568);
  assert.deepEqual(y68.rows.map(r => [r.code, r.qty, r.value]), [['S 9809 XL', 10, 3000], ['S 9879', 15, 3750]]);
  assert.equal(y68.totalQty, 25);
  assert.equal(y68.totalValue, 6750);
  const y69 = C.yearSummary(d, 2569);
  assert.equal(y69.rows.find(r => r.code === 'S 9879').qty, 175);
  assert.equal(y69.rows.find(r => r.code === 'S 9809 XL').qty, 10); // 2027 sale excluded
  assert.equal(y69.totalValue, 175 * 250 + 10 * 300);
});

test('validateEntry: errors', () => {
  const d = sample();
  const v = (x) => C.validateEntry(d, Object.assign({ date: '5-1-69', productId: 'p1' }, x)).errors;
  assert.ok(v({ inQty: '', outQty: '' }).length);
  assert.ok(v({ inQty: '5', outQty: '5' }).length);
  assert.ok(v({ inQty: '-5' }).length);
  assert.ok(v({ inQty: '1.5' }).length);
  assert.ok(v({ outQty: '0' }).length);
  assert.ok(v({ inQty: '5', date: '31-2-69' }).length);
  assert.ok(v({ inQty: '5', productId: 'nope' }).length);
  assert.ok(v({ outQty: '5', po: 'SH1' }).length);
  assert.deepEqual(v({ inQty: '1,000', po: 'SH002' }), []);
});

test('validateEntry: warns on negative balance and duplicate invoice', () => {
  const d = sample();
  const r = C.validateEntry(d, { date: '6-1-69', productId: 'p1', outQty: '500', invoice: '76/38' }, { today: '2026-12-31' });
  assert.equal(r.errors.length, 0);
  assert.ok(r.warnings.some(w => w.includes('ติดลบ')));
  assert.ok(r.warnings.some(w => w.includes('76/38')));
  // same invoice on a different product is normal (one invoice, many items)
  const r2 = C.validateEntry(d, { date: '6-1-69', productId: 'p2', outQty: '1', invoice: '76/38' }, { today: '2026-12-31' });
  assert.deepEqual(r2.warnings, []);
  // editing an existing entry does not count itself as duplicate
  const r3 = C.validateEntry(d, { id: 'e2', date: '5-1-69', productId: 'p1', outQty: '24', invoice: '76/38' }, { today: '2026-12-31' });
  assert.deepEqual(r3.warnings, []);
});

test('validateEntry: back-dated sale that makes a LATER balance negative is caught', () => {
  const d = sample();
  // p1 balance on 2 Jan is 15 (receipt comes 3 Jan); selling 20 on 2 Jan dips to -5
  const r = C.validateEntry(d, { date: '2-1-69', productId: 'p1', outQty: '20', invoice: 'X1' }, { today: '2026-12-31' });
  assert.ok(r.warnings.some(w => w.includes('ติดลบ')));
});

test('suggestReceipt rounds up to the step and never leaves negative', () => {
  assert.deepEqual(C.suggestReceipt(15, 63, 100), { ok: true, qty: 100, need: 48, after: 115, remainAfterSales: 52 });
  assert.equal(C.suggestReceipt(15, 185, 200).qty, 200);
  assert.equal(C.suggestReceipt(15, 216, 200).qty, 400);
  assert.equal(C.suggestReceipt(100, 60, 100).qty, 0);
  assert.equal(C.suggestReceipt(-10, 0, 100).qty, 100);
  assert.equal(C.suggestReceipt(0, 'x', 100).ok, false);
});

test('order numbers continue from SH029 baseline and existing orders', () => {
  const d = C.createEmptyData();
  assert.equal(C.nextOrderNo(d), 'SH030');
  d.orders.push({ no: 'SH041' }, { no: 'sh 7' }, { no: 'weird' });
  assert.equal(C.nextOrderNo(d), 'SH042');
  assert.equal(C.orderNumberValue('SH0099'), 99);
  assert.equal(C.formatOrderNo(1000), 'SH1000');
});

test('validateOrder and postOrderToLedger (re-post replaces, not duplicates)', () => {
  const d = sample();
  const draft = {
    id: 'o1', no: 'sh030', date: '19-5-69', orderedBy: 'x',
    lines: [{ code: 's 9879', qty: '50' }, { code: '', qty: '' }, { code: 'S 9999', qty: '100' }]
  };
  const r = C.validateOrder(d, draft);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.unknown, ['S 9999']);
  assert.equal(r.order.no, 'SH030');
  assert.equal(r.order.lines.length, C.ORDER_ROWS);
  assert.throws(() => C.postOrderToLedger(d, r.order, r.order.date));

  d.products.push({ id: 'p3', code: 'S 9999', cost: 0 });
  d.orders.push(r.order);
  let d2 = C.postOrderToLedger(d, r.order, '2026-05-20');
  const posted = d2.entries.filter(e => e.orderId === 'o1');
  assert.equal(posted.length, 2);
  assert.ok(posted.every(e => e.type === 'in' && e.po === 'SH030' && e.date === '2026-05-20'));
  assert.equal(d2.orders[0].postedAt, '2026-05-20');
  d2 = C.postOrderToLedger(d2, r.order, '2026-05-21');
  assert.equal(d2.entries.filter(e => e.orderId === 'o1').length, 2);
  assert.equal(new Set(d2.entries.map(e => e.seq)).size, d2.entries.length);

  assert.ok(C.validateOrder(d, Object.assign({}, draft, { id: 'o2', no: 'SH030' })).errors.some(e => e.includes('มีอยู่แล้ว')));
  assert.ok(C.validateOrder(d, { id: 'o3', no: 'SH031', date: '1-1-69', lines: [] }).errors.length);
  assert.ok(C.validateOrder(d, { id: 'o3', no: 'SH031', date: '1-1-69', lines: [{ code: 'A', qty: '0' }] }).errors.length);
});

test('migrate: fills defaults, rejects broken or newer files', () => {
  const d = C.migrate({ products: [{ id: 'p', code: ' s  9879 ', cost: '250' }] });
  assert.equal(d.products[0].code, 'S 9879');
  assert.equal(d.products[0].cost, 250);
  assert.equal(d.company.taxId, C.DEFAULT_TAX_ID);
  assert.throws(() => C.migrate(null));
  assert.throws(() => C.migrate({ schema: 99 }));
  assert.throws(() => C.migrate({ products: [], entries: [{ id: 'x', productId: 'missing', date: '2026-01-01', type: 'in', qty: 1 }] }));
  const s = sample();
  assert.deepEqual(C.migrate(JSON.parse(JSON.stringify(s))).entries, s.entries);
});

test('validateProduct', () => {
  const d = sample();
  assert.ok(C.validateProduct(d, 's 9879', '250').errors.length); // duplicate
  assert.deepEqual(C.validateProduct(d, 's 9879', '260', 'p1').errors, []);
  assert.ok(C.validateProduct(d, 'S 1', 'abc').errors.length);
  assert.equal(C.validateProduct(d, 'S 1', '').cost, 0);
});
