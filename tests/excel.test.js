'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');
const ExcelJS = require('exceljs');
const C = require('../src/core/core.js');
const X = require('../src/main/excel.js');

function data() {
  const d = C.createEmptyData();
  d.products = [{ id: 'p1', code: 'S 9879', cost: 250 }, { id: 'p2', code: 'S 9809/XL', cost: 300 }];
  const e = (id, seq, date, productId, type, qty, po, invoice) => ({ id, seq, date, productId, type, qty, po: po || '', invoice: invoice || '', note: '', orderId: '' });
  d.entries = [
    e('a', 1, '2025-12-31', 'p1', 'open', 15),
    e('c', 3, '2026-01-05', 'p1', 'out', 24, '', '76/38'),
    e('b', 2, '2026-01-03', 'p1', 'in', 200, 'SH001'),
    e('d', 4, '2026-01-05', 'p2', 'out', 4, '', '76/38')
  ];
  return C.migrate(d);
}

async function roundTrip(wb) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stock-')), 'x.xlsx');
  await wb.xlsx.writeFile(file);
  const back = new ExcelJS.Workbook();
  await back.xlsx.readFile(file);
  return back;
}

const val = c => (c.value && c.value.formula ? c.value.result : c.value);

test('ledger workbook: sorted ledger, year summary with formulas, sheet per product', async () => {
  const wb = await roundTrip(X.buildLedgerWorkbook(data(), { beYear: 2569 }));
  const names = wb.worksheets.map(w => w.name);
  assert.deepEqual(names, ['สมุดสต็อก', 'คงเหลือ 31-12-2569', 'S 9879', 'S 9809-XL']);

  const led = wb.getWorksheet('สมุดสต็อก');
  const rows = [];
  led.eachRow((r, n) => { if (n > 4) rows.push(r.values.slice(1, 8).map(v => (v === undefined ? null : v))); });
  assert.deepEqual(rows[0], ['วัน เดือน ปี', 'เบอร์โช้คอัพ', 'เลขที่ใบสั่งผลิต', 'เลขที่ใบกำกับภาษี', 'จ่าย/ตัว', 'รับ/ตัว', 'คงเหลือ/ตัว']);
  assert.deepEqual(rows.slice(1).map(r => [r[0], r[1], r[6]]), [
    ['31-12-68', 'S 9879', 15], ['3-1-69', 'S 9879', 215], ['5-1-69', 'S 9879', 191], ['5-1-69', 'S 9809/XL', -4]
  ]);

  const sum = wb.getWorksheet('คงเหลือ 31-12-2569');
  assert.match(sum.getCell('A1').value, /^สต็อกสินค้า.* ณ วันที่ 31 ธันวาคม 2569$/);
  let total = null;
  const codes = [];
  sum.eachRow(r => {
    if (r.getCell(1).value === 'รวมทั้งหมด') total = r;
    if (/^S /.test(r.getCell(1).value || '')) codes.push(r.getCell(1).value);
  });
  assert.deepEqual(codes, ['S 9879', 'S 9809/XL']); // XL family after plain S
  assert.ok(total, 'has grand total row');
  assert.equal(val(total.getCell(2)), 187);
  assert.equal(val(total.getCell(4)), 191 * 250 - 4 * 300);
});

test('order workbook matches the paper form: title, header fields, 22 numbered rows', async () => {
  const d = data();
  const o = C.emptyOrder(d);
  o.date = '2026-05-19';
  o.lines[0] = { code: 'S 9879', qty: 50 };
  o.lines[6] = { code: 'S 9876 XL', qty: 100 };
  const wb = await roundTrip(X.buildOrderWorkbook(o));
  const ws = wb.worksheets[0];
  assert.equal(ws.name, 'SH030');
  assert.equal(ws.getCell('A1').value, 'ใบสั่งผลิตโช้คอัพ');
  assert.equal(ws.getCell('C3').value, '19-5-69');
  assert.equal(ws.getCell('E3').value, 'SH030');
  assert.equal(ws.getCell('C4').value, C.DEFAULT_COMPANY);
  assert.equal(ws.getCell('A6').value, 'เบอร์โช้คอัพ');
  assert.equal(ws.getCell('D6').value, 'จำนวน/ตัว');
  assert.equal(ws.getCell('A7').value, 1);
  assert.equal(ws.getCell('B7').value, 'S 9879');
  assert.equal(ws.getCell('D7').value, 50);
  assert.equal(ws.getCell('B13').value, 'S 9876 XL');
  assert.equal(ws.getCell('A28').value, 22);
  assert.equal(ws.getCell('A29').value, null);
  assert.equal(ws.pageSetup.paperSize, 9);
});

test('year summary sheet: one table per family with subtotals, grand total = sum of subtotals', async () => {
  const d = C.createEmptyData();
  const add = (id, code, cost, qty) => {
    d.products.push({ id, code, cost });
    d.entries.push({ id: 'e' + id, seq: d.entries.length + 1, date: '2025-12-31', productId: id, type: 'open', qty, po: '', invoice: '', note: '', orderId: '' });
  };
  add('a', 'VIOS 2014', 550, 8); add('b', 'S 9804', 250, 12); add('c', 'S 9801', 250, 2); add('d', 'S 9809 XL', 300, 10); add('e', 'SR 9952', 250, 1);
  const wb = await roundTrip(X.buildLedgerWorkbook(C.migrate(d), { beYear: 2568 }));
  const ws = wb.getWorksheet('คงเหลือ 31-12-2568');
  const firstCol = [];
  ws.eachRow(r => firstCol.push(r.getCell(1).value));
  const body = firstCol.filter(v => v && !/^สต็อกสินค้า|^เลขประจำตัว/.test(v));
  assert.deepEqual(body, [
    'รุ่นรถ / อื่น ๆ', 'รหัสสินค้า', 'VIOS 2014', 'รวมรุ่นรถ / อื่น ๆ',
    'กลุ่ม S', 'รหัสสินค้า', 'S 9801', 'S 9804', 'รวมกลุ่ม S',
    'กลุ่ม S XL', 'รหัสสินค้า', 'S 9809 XL', 'รวมกลุ่ม S XL',
    'กลุ่ม SR', 'รหัสสินค้า', 'SR 9952', 'รวมกลุ่ม SR',
    'รวมทั้งหมด'
  ]);
  let gt;
  ws.eachRow(r => { if (r.getCell(1).value === 'รวมทั้งหมด') gt = r; });
  assert.equal(val(gt.getCell(2)), 33);
  assert.equal(val(gt.getCell(4)), 8 * 550 + 14 * 250 + 10 * 300 + 250);
});
