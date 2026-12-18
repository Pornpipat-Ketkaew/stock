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
  assert.deepEqual(names, ['สมุดสต็อก', 'คงเหลือ 31-12-2569', 'S 9809-XL', 'S 9879']);

  const led = wb.getWorksheet('สมุดสต็อก');
  const rows = [];
  led.eachRow((r, n) => { if (n > 4) rows.push(r.values.slice(1, 8).map(v => (v === undefined ? null : v))); });
  assert.deepEqual(rows[0], ['วัน เดือน ปี', 'เบอร์โช้คอัพ', 'เลขที่ใบสั่งผลิต', 'เลขที่ใบกำกับภาษี', 'จ่าย/ตัว', 'รับ/ตัว', 'คงเหลือ/ตัว']);
  assert.deepEqual(rows.slice(1).map(r => [r[0], r[1], r[6]]), [
    ['31-12-68', 'S 9879', 15], ['3-1-69', 'S 9879', 215], ['5-1-69', 'S 9879', 191], ['5-1-69', 'S 9809/XL', -4]
  ]);

  const sum = wb.getWorksheet('คงเหลือ 31-12-2569');
  let total = null;
  sum.eachRow(r => { if (r.getCell(2).value === 'รวม') total = r; });
  assert.ok(total, 'has total row');
  assert.equal(val(total.getCell(3)), 187);
  assert.equal(val(total.getCell(5)), 191 * 250 - 4 * 300);
  assert.match(total.getCell(5).value.formula, /^SUM\(E\d+:E\d+\)$/);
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
