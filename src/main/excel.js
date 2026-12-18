'use strict';
/* excel.js — builds .xlsx workbooks with exceljs (main process only). */
const ExcelJS = require('exceljs');
const C = require('../core/core.js');

const FONT = 'Tahoma';
const thin = { style: 'thin', color: { argb: 'FF000000' } };
const BOX = { top: thin, left: thin, bottom: thin, right: thin };
const HEAD_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCE6F2' } };

function styleHeaderRow(row) {
  row.font = { name: FONT, bold: true, size: 11 };
  row.eachCell(c => {
    c.fill = HEAD_FILL;
    c.border = BOX;
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  });
}

function boxRow(row, n) {
  for (let i = 1; i <= n; i++) row.getCell(i).border = BOX;
}

function titleBlock(ws, data, subtitle, cols) {
  const add = (text, opts) => {
    const r = ws.addRow([text]);
    ws.mergeCells(r.number, 1, r.number, cols);
    r.getCell(1).font = Object.assign({ name: FONT, size: 11 }, opts || {});
    r.getCell(1).alignment = { horizontal: 'center' };
  };
  add('รายงานสินค้าคงเหลือ', { bold: true, size: 14 });
  add('ชื่อสถานประกอบการ ' + data.company.name + '   เลขประจำตัวผู้เสียภาษีอากร ' + data.company.taxId);
  if (subtitle) add(subtitle, { bold: true });
  ws.addRow([]);
}

function pageSetup(ws, landscape) {
  ws.pageSetup = {
    paperSize: 9, orientation: landscape ? 'landscape' : 'portrait',
    fitToPage: true, fitToWidth: 1, fitToHeight: 0,
    margins: { left: 0.5, right: 0.5, top: 0.6, bottom: 0.6, header: 0.3, footer: 0.3 }
  };
}

function safeSheetName(name, used) {
  let base = String(name).replace(/[\\/?*[\]:]/g, '-').slice(0, 28) || 'sheet';
  let n = base, i = 1;
  while (used.has(n.toLowerCase())) n = base.slice(0, 25) + '_' + (++i);
  used.add(n.toLowerCase());
  return n;
}

const LEDGER_HEAD = ['วัน เดือน ปี', 'เบอร์โช้คอัพ', 'เลขที่ใบสั่งผลิต', 'เลขที่ใบกำกับภาษี', 'จ่าย/ตัว', 'รับ/ตัว', 'คงเหลือ/ตัว'];

function ledgerRow(e, code, bal) {
  const out = e.type === 'out';
  return [C.formatDate(e.date), code, e.type === 'open' ? 'ยอดยกมา' : e.po, e.invoice,
    out ? e.qty : null, out ? null : e.qty, bal];
}

function addSummarySheet(wb, data, beYear, used) {
  const sum = C.yearSummary(data, beYear);
  const ws = wb.addWorksheet(safeSheetName('คงเหลือ 31-12-' + beYear, used));
  titleBlock(ws, data, 'สินค้าคงเหลือ ณ วันที่ ' + C.formatDateLong(sum.asOf), 5);
  const h = ws.addRow(['ลำดับ', 'เบอร์โช้คอัพ', 'จำนวนคงเหลือ (ตัว)', 'ราคาทุน/ตัว (บาท)', 'มูลค่า (บาท)']);
  styleHeaderRow(h);
  const first = h.number + 1;
  sum.rows.forEach((r, i) => {
    const row = ws.addRow([i + 1, r.code, r.qty, r.cost, null]);
    row.getCell(5).value = { formula: 'C' + row.number + '*D' + row.number, result: r.value };
    boxRow(row, 5);
    if (r.qty < 0) row.getCell(3).font = { name: FONT, color: { argb: 'FFC00000' }, bold: true };
  });
  const last = ws.lastRow.number;
  const t = ws.addRow(['', 'รวม', null, null, null]);
  if (sum.rows.length) {
    t.getCell(3).value = { formula: 'SUM(C' + first + ':C' + last + ')', result: sum.totalQty };
    t.getCell(5).value = { formula: 'SUM(E' + first + ':E' + last + ')', result: sum.totalValue };
  }
  t.font = { name: FONT, bold: true };
  boxRow(t, 5);
  ws.columns = [{ width: 8 }, { width: 24 }, { width: 18 }, { width: 18 }, { width: 18 }];
  ws.getColumn(3).numFmt = '#,##0';
  ws.getColumn(4).numFmt = '#,##0.00';
  ws.getColumn(5).numFmt = '#,##0.00';
  pageSetup(ws, false);
  ws.views = [{ state: 'frozen', ySplit: h.number }];
}

/** opts: {beYear} */
function buildLedgerWorkbook(data, opts) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'stock';
  wb.created = new Date();
  const used = new Set();
  const products = new Map(data.products.map(p => [p.id, p]));
  const bal = C.computeBalances(data.entries);

  // 1) all entries, sorted by date
  const ws = wb.addWorksheet(safeSheetName('สมุดสต็อก', used));
  titleBlock(ws, data, 'สมุดสต็อกทุกเบอร์ (เรียงตามวันที่)', LEDGER_HEAD.length);
  const h = ws.addRow(LEDGER_HEAD);
  styleHeaderRow(h);
  for (const e of C.sortEntries(data.entries)) {
    const p = products.get(e.productId);
    const r = ws.addRow(ledgerRow(e, p ? p.code : '?', bal.get(e.id)));
    boxRow(r, LEDGER_HEAD.length);
    if (bal.get(e.id) < 0) r.getCell(7).font = { name: FONT, bold: true, color: { argb: 'FFC00000' } };
  }
  ws.columns = [{ width: 13 }, { width: 18 }, { width: 17 }, { width: 18 }, { width: 11 }, { width: 11 }, { width: 13 }];
  [5, 6, 7].forEach(i => { ws.getColumn(i).numFmt = '#,##0'; });
  ws.autoFilter = { from: { row: h.number, column: 1 }, to: { row: h.number, column: LEDGER_HEAD.length } };
  ws.views = [{ state: 'frozen', ySplit: h.number }];
  pageSetup(ws, false);

  // 2) year-end summary
  addSummarySheet(wb, data, (opts && opts.beYear) || C.beYearOf(C.todayIso()), used);

  // 3) one sheet per product, same layout as the paper stock card
  for (const p of C.sortedProducts(data)) {
    const s = wb.addWorksheet(safeSheetName(p.code, used));
    titleBlock(s, data, 'เบอร์โช้คอัพ ' + p.code + '   ราคาทุน/ตัว ' + C.fmtMoney(p.cost) + ' บาท', 6);
    const hh = s.addRow(['วัน เดือน ปี', 'เลขที่ใบสั่งผลิต', 'เลขที่ใบกำกับภาษี', 'จ่าย/ตัว', 'รับ/ตัว', 'คงเหลือ/ตัว']);
    styleHeaderRow(hh);
    for (const e of C.sortEntries(data.entries.filter(x => x.productId === p.id))) {
      const row = ledgerRow(e, p.code, bal.get(e.id));
      row.splice(1, 1);
      boxRow(s.addRow(row), 6);
    }
    s.columns = [{ width: 13 }, { width: 17 }, { width: 18 }, { width: 11 }, { width: 11 }, { width: 13 }];
    [4, 5, 6].forEach(i => { s.getColumn(i).numFmt = '#,##0'; });
    pageSetup(s, false);
  }
  return wb;
}

/** Production order laid out like the paper form: title, dotted header lines, 22 numbered rows. */
function buildOrderWorkbook(order) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'stock';
  const ws = wb.addWorksheet(safeSheetName(order.no || 'ใบสั่งผลิต', new Set()));
  ws.columns = [{ width: 5 }, { width: 11 }, { width: 26 }, { width: 16 }, { width: 26 }];
  const f = (o) => Object.assign({ name: FONT, size: 13 }, o || {});
  const dotted = { bottom: { style: 'dotted', color: { argb: 'FF000000' } } };

  ws.mergeCells('A1:E1');
  ws.getCell('A1').value = 'ใบสั่งผลิตโช้คอัพ';
  ws.getCell('A1').font = f({ bold: true, size: 18 });
  ws.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 34;
  ws.addRow([]);

  ws.mergeCells('A3:B3');
  ws.getCell('A3').value = 'วันที่';
  ws.getCell('C3').value = C.formatDate(order.date);
  ws.getCell('D3').value = 'เลขที่ใบสั่งผลิต';
  ws.getCell('E3').value = order.no;
  ws.mergeCells('A4:B4');
  ws.getCell('A4').value = 'ผู้สั่งผลิต';
  ws.mergeCells('C4:E4');
  ws.getCell('C4').value = order.orderedBy;
  for (const a of ['A3', 'C3', 'D3', 'E3', 'A4', 'C4']) ws.getCell(a).font = f({ bold: a[0] === 'A' || a === 'D3' });
  for (const a of ['C3', 'E3', 'C4', 'D4', 'E4']) {
    ws.getCell(a).border = dotted;
    ws.getCell(a).alignment = { horizontal: 'center' };
  }
  ws.getCell('D3').alignment = { horizontal: 'right' };
  ws.getRow(3).height = 24;
  ws.getRow(4).height = 24;
  ws.addRow([]);

  const hr = 6;
  ws.mergeCells('A' + hr + ':C' + hr);
  ws.mergeCells('D' + hr + ':E' + hr);
  ws.getCell('A' + hr).value = 'เบอร์โช้คอัพ';
  ws.getCell('D' + hr).value = 'จำนวน/ตัว';
  for (const a of ['A', 'D']) {
    const c = ws.getCell(a + hr);
    c.font = f({ bold: true });
    c.alignment = { horizontal: 'center', vertical: 'middle' };
  }
  ws.getRow(hr).height = 26;
  const border = (r) => {
    ws.getCell('A' + r).border = { top: thin, bottom: thin, left: thin };
    ws.getCell('B' + r).border = { top: thin, bottom: thin };
    ws.getCell('C' + r).border = { top: thin, bottom: thin, right: thin };
    ws.getCell('D' + r).border = { top: thin, bottom: thin, left: thin };
    ws.getCell('E' + r).border = { top: thin, bottom: thin, right: thin };
  };
  border(hr);
  for (let i = 0; i < C.ORDER_ROWS; i++) {
    const r = hr + 1 + i;
    const l = order.lines[i] || {};
    ws.mergeCells('B' + r + ':C' + r);
    ws.mergeCells('D' + r + ':E' + r);
    ws.getCell('A' + r).value = i + 1;
    ws.getCell('A' + r).font = f({ size: 10 });
    ws.getCell('A' + r).alignment = { horizontal: 'left', vertical: 'top' };
    ws.getCell('B' + r).value = l.code || null;
    ws.getCell('B' + r).font = f();
    ws.getCell('B' + r).alignment = { vertical: 'middle' };
    ws.getCell('D' + r).value = l.code && l.qty ? l.qty : null;
    ws.getCell('D' + r).font = f();
    ws.getCell('D' + r).alignment = { horizontal: 'center', vertical: 'middle' };
    ws.getCell('D' + r).numFmt = '#,##0';
    ws.getRow(r).height = 25;
    border(r);
  }
  ws.pageSetup = {
    paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1,
    horizontalCentered: true,
    margins: { left: 0.6, right: 0.6, top: 0.6, bottom: 0.5, header: 0.3, footer: 0.3 }
  };
  ws.pageSetup.printArea = 'A1:E' + (hr + C.ORDER_ROWS);
  return wb;
}

module.exports = { buildLedgerWorkbook, buildOrderWorkbook };
