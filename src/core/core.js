/*
 * core.js — business logic for the stock app.
 * Pure functions only (no DOM, no Node APIs) so the same file runs in the
 * Electron renderer (as window.Core) and in Node tests (via require).
 *
 * Data model (stored as JSON):
 * {
 *   schema: 1,
 *   company: { name, taxId },
 *   settings: { lowStockLevel, lastOrderBaseline },
 *   products: [{ id, code, cost }],
 *   entries:  [{ id, seq, date:'YYYY-MM-DD', productId, type:'open'|'in'|'out',
 *                qty, po, invoice, note, orderId }],
 *   orders:   [{ id, no:'SH030', date, orderedBy, lines:[{code, qty}], postedAt }],
 *   nextSeq
 * }
 * Dates are stored as ISO (Gregorian) and shown as d-m-yy in the Thai
 * Buddhist Era (e.g. 2026-01-05 -> "5-1-69").
 */
(function (root) {
  'use strict';

  const SCHEMA = 1;
  const BE_OFFSET = 543;
  const ORDER_ROWS = 22;
  const THAI_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
    'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
  const DEFAULT_COMPANY = 'บริษัทกิจรุ่งเรืองโช้คอัพอินดัสทรี จำกัด';
  const DEFAULT_TAX_ID = '0735547003241';

  /* ---------- small helpers ---------- */
  const pad2 = n => String(n).padStart(2, '0');
  const isInt = n => Number.isInteger(n);

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function normalizeCode(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toUpperCase();
  }

  function toInt(v) {
    if (v === null || v === undefined) return NaN;
    const s = String(v).replace(/,/g, '').trim();
    if (s === '') return NaN;
    if (!/^-?\d+$/.test(s)) return NaN;
    return parseInt(s, 10);
  }

  function toMoney(v) {
    const s = String(v == null ? '' : v).replace(/,/g, '').trim();
    if (s === '') return 0;
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
    return Math.round(parseFloat(s) * 100) / 100;
  }

  function fmtNum(n) {
    if (n === null || n === undefined || n === '' || isNaN(n)) return '';
    return Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  function fmtMoney(n) {
    return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  /* ---------- dates ---------- */
  function isoFromParts(y, m, d) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return y + '-' + pad2(m) + '-' + pad2(d);
  }

  /** Parse "5-1-69", "5/1/69", "05.01.2569", "5-1-2026". Returns {ok, iso, error}. */
  function parseDate(input) {
    const s = String(input == null ? '' : input).trim();
    if (!s) return { ok: false, error: 'กรุณาใส่วันที่' };
    const m = /^(\d{1,2})\s*[-/.]\s*(\d{1,2})\s*[-/.]\s*(\d{2}|\d{4})$/.exec(s);
    if (!m) return { ok: false, error: 'รูปแบบวันที่ต้องเป็น วัน-เดือน-ปี เช่น 5-1-69' };
    const d = +m[1], mo = +m[2];
    let y = +m[3];
    if (m[3].length === 2) y = 2500 + y - BE_OFFSET;   // 2-digit = Buddhist Era 25yy
    else if (y >= 2400) y -= BE_OFFSET;                // 4-digit BE
    if (mo < 1 || mo > 12) return { ok: false, error: 'เดือนต้องอยู่ระหว่าง 1-12' };
    const iso = isoFromParts(y, mo, d);
    if (!iso) return { ok: false, error: 'ไม่มีวันที่ ' + s + ' ในปฏิทิน' };
    return { ok: true, iso };
  }

  function partsOf(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
  }

  /** ISO -> "5-1-69" */
  function formatDate(iso) {
    const p = partsOf(iso);
    if (!p) return '';
    return p.d + '-' + p.m + '-' + pad2((p.y + BE_OFFSET) % 100);
  }

  /** ISO -> "5 มกราคม 2569" */
  function formatDateLong(iso) {
    const p = partsOf(iso);
    if (!p) return '';
    return p.d + ' ' + THAI_MONTHS[p.m - 1] + ' ' + (p.y + BE_OFFSET);
  }

  function beYearOf(iso) {
    const p = partsOf(iso);
    return p ? p.y + BE_OFFSET : null;
  }

  function todayIso(now) {
    const d = now || new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function yearEndIso(beYear) {
    return (beYear - BE_OFFSET) + '-12-31';
  }

  /* ---------- data container ---------- */
  function createEmptyData() {
    return {
      schema: SCHEMA,
      company: { name: DEFAULT_COMPANY, taxId: DEFAULT_TAX_ID },
      settings: { lowStockLevel: 10, lastOrderBaseline: 29 },
      products: [],
      entries: [],
      orders: [],
      nextSeq: 1
    };
  }

  /** Validate & fill defaults on loaded/restored data. Throws Error(thai message) if unusable. */
  function migrate(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('ไฟล์ข้อมูลไม่ถูกต้อง');
    if (raw.schema && raw.schema > SCHEMA) throw new Error('ไฟล์นี้มาจากโปรแกรมรุ่นใหม่กว่า กรุณาอัปเดตโปรแกรมก่อน');
    const d = createEmptyData();
    if (raw.company && typeof raw.company === 'object') {
      d.company.name = String(raw.company.name ?? d.company.name);
      d.company.taxId = String(raw.company.taxId ?? d.company.taxId);
    }
    if (raw.settings && typeof raw.settings === 'object') {
      const low = toInt(raw.settings.lowStockLevel);
      if (low >= 0) d.settings.lowStockLevel = low;
      const lb = toInt(raw.settings.lastOrderBaseline);
      if (lb >= 0) d.settings.lastOrderBaseline = lb;
    }
    for (const k of ['products', 'entries', 'orders']) {
      if (raw[k] !== undefined && !Array.isArray(raw[k])) throw new Error('ไฟล์ข้อมูลเสีย (' + k + ')');
    }
    const ids = new Set();
    d.products = (raw.products || []).map(p => {
      const code = normalizeCode(p.code);
      if (!p.id || !code) throw new Error('ไฟล์ข้อมูลเสีย (สินค้าไม่มีรหัส)');
      ids.add(p.id);
      const cost = Number(p.cost);
      return { id: String(p.id), code, cost: isFinite(cost) && cost >= 0 ? cost : 0 };
    });
    let maxSeq = 0;
    d.entries = (raw.entries || []).map(e => {
      if (!e.id || !ids.has(e.productId) || !partsOf(e.date) || !['open', 'in', 'out'].includes(e.type) || !isInt(e.qty)) {
        throw new Error('ไฟล์ข้อมูลเสีย (รายการสต็อก)');
      }
      const seq = isInt(e.seq) ? e.seq : ++maxSeq;
      maxSeq = Math.max(maxSeq, seq);
      return {
        id: String(e.id), seq, date: e.date, productId: e.productId, type: e.type, qty: e.qty,
        po: String(e.po || ''), invoice: String(e.invoice || ''), note: String(e.note || ''),
        orderId: e.orderId ? String(e.orderId) : ''
      };
    });
    d.orders = (raw.orders || []).map(o => {
      if (!o.id || !partsOf(o.date)) throw new Error('ไฟล์ข้อมูลเสีย (ใบสั่งผลิต)');
      const lines = Array.isArray(o.lines) ? o.lines : [];
      return {
        id: String(o.id), no: String(o.no || ''), date: o.date, orderedBy: String(o.orderedBy || ''),
        lines: Array.from({ length: ORDER_ROWS }, (_, i) => ({
          code: normalizeCode(lines[i] && lines[i].code),
          qty: lines[i] && isInt(lines[i].qty) ? lines[i].qty : null
        })),
        postedAt: o.postedAt || ''
      };
    });
    d.nextSeq = Math.max(toInt(raw.nextSeq) || 1, maxSeq + 1);
    return d;
  }

  /* ---------- products ---------- */
  function findProductByCode(data, code) {
    const c = normalizeCode(code);
    return data.products.find(p => p.code === c) || null;
  }

  function validateProduct(data, code, cost, editingId) {
    const errors = [];
    const c = normalizeCode(code);
    if (!c) errors.push('กรุณาใส่เบอร์โช้คอัพ');
    else if (c.length > 40) errors.push('เบอร์โช้คอัพยาวเกินไป');
    const dup = c && data.products.find(p => p.code === c && p.id !== editingId);
    if (dup) errors.push('มีเบอร์ ' + c + ' อยู่แล้ว');
    const m = toMoney(cost);
    if (isNaN(m)) errors.push('ราคาทุนต้องเป็นตัวเลข (ทศนิยมไม่เกิน 2 ตำแหน่ง)');
    return { errors, code: c, cost: m };
  }

  /**
   * Split a shock code into its family and number so codes of one family stay together:
   * "S 9804-2K" -> {group:'S', num:9804, rest:'2K'}; "S 9809 XL" -> group 'S XL';
   * "SR 9952-K" -> group 'SR'. Codes that are not 1-3 letters + 3+ digits (car models such as
   * "VIOS 2014", "หัวเก๋ง HINO R") belong to the name group, shown first.
   */
  function codeParts(code) {
    const c = normalizeCode(code);
    const m = /^([A-Z]{1,3})\s*-?\s*(\d{3,})(.*)$/.exec(c); // e.g. S, SR, SRG + 3+ digits
    if (!m) return { named: true, group: '', num: 0, rest: c };
    const rest = m[3].replace(/^[\s\/-]+/, '');
    const xl = /(^|[\s\/-])XL($|[\s\/-])/.test(rest);
    return { named: false, group: m[1] + (xl ? ' XL' : ''), prefix: m[1], xl, num: parseInt(m[2], 10), rest: xl ? rest.replace(/(^|[\s\/-])XL($|[\s\/-])/, ' ').trim() : rest };
  }

  /** Group label used by summaries: 'S', 'S XL', 'SR', ... or '' for named items. */
  function codeGroup(code) {
    return codeParts(code).group;
  }

  /** Dictionary-then-number order: named items, then S, S XL, SR, SRG...; inside a family by number. */
  function compareCodes(a, b) {
    const x = codeParts(a), y = codeParts(b);
    if (x.named !== y.named) return x.named ? -1 : 1;
    if (x.named) return x.rest.localeCompare(y.rest, 'en', { numeric: true });
    if (x.prefix !== y.prefix) return x.prefix < y.prefix ? -1 : 1;
    if (x.xl !== y.xl) return x.xl ? 1 : -1;
    if (x.num !== y.num) return x.num - y.num;
    if (!x.rest !== !y.rest) return x.rest ? 1 : -1;
    return x.rest.localeCompare(y.rest, 'en', { numeric: true });
  }

  function sortedProducts(data) {
    return data.products.slice().sort((a, b) => compareCodes(a.code, b.code));
  }

  /** stockSummary rows split into families, each with its own subtotal. */
  function groupSummary(sum) {
    const groups = [];
    for (const r of sum.rows) {
      const g = codeGroup(r.code);
      let cur = groups[groups.length - 1];
      if (!cur || cur.group !== g) { cur = { group: g, rows: [], totalQty: 0, totalValue: 0 }; groups.push(cur); }
      cur.rows.push(r);
      cur.totalQty += r.qty;
      cur.totalValue = Math.round((cur.totalValue + r.value) * 100) / 100;
    }
    return groups;
  }

  /* ---------- ledger ---------- */
  const TYPE_ORDER = { open: 0, in: 1, out: 2 };

  /** Ledger order: by date, opening balance first, then entry order (seq). */
  function compareEntries(a, b) {
    if (a.date !== b.date) return a.date < b.date ? -1 : 1;
    if (a.type === 'open' && b.type !== 'open') return -1;
    if (b.type === 'open' && a.type !== 'open') return 1;
    return (a.seq || 0) - (b.seq || 0);
  }

  function sortEntries(entries) {
    return entries.slice().sort(compareEntries);
  }

  function signed(e) {
    return e.type === 'out' ? -e.qty : e.qty;
  }

  /** Map entryId -> running balance of that entry's product, after the entry. */
  function computeBalances(entries) {
    const bal = {};
    const out = new Map();
    for (const e of sortEntries(entries)) {
      bal[e.productId] = (bal[e.productId] || 0) + signed(e);
      out.set(e.id, bal[e.productId]);
    }
    return out;
  }

  /** Balance of one product at end of day `iso` (inclusive). iso omitted = all time. */
  function balanceAsOf(entries, productId, iso) {
    let b = 0;
    for (const e of entries) {
      if (e.productId === productId && (!iso || e.date <= iso)) b += signed(e);
    }
    return b;
  }

  /** Products whose running balance dips below zero anywhere: [{productId, date, balance}] (first dip). */
  function findNegatives(entries) {
    const bal = {};
    const seen = new Set();
    const res = [];
    for (const e of sortEntries(entries)) {
      bal[e.productId] = (bal[e.productId] || 0) + signed(e);
      if (bal[e.productId] < 0 && !seen.has(e.productId)) {
        seen.add(e.productId);
        res.push({ productId: e.productId, date: e.date, balance: bal[e.productId], entryId: e.id });
      }
    }
    return res;
  }

  /**
   * Validate an entry draft. draft: {id?, date (text), productId, inQty, outQty, po, invoice}
   * Returns {errors:[], warnings:[], entry} — entry is a normalized object when no errors.
   */
  function validateEntry(data, draft, opts) {
    const o = opts || {};
    const errors = [];
    const warnings = [];
    const pd = parseDate(draft.date);
    if (!pd.ok) errors.push(pd.error);
    const product = data.products.find(p => p.id === draft.productId);
    if (!product) errors.push('กรุณาเลือกเบอร์โช้คอัพ');

    const inS = String(draft.inQty == null ? '' : draft.inQty).trim();
    const outS = String(draft.outQty == null ? '' : draft.outQty).trim();
    const isOpen = draft.type === 'open';
    let type = null, qty = NaN;
    if (isOpen) {
      type = 'open'; qty = toInt(inS);
      if (!(qty >= 0)) errors.push('ยอดยกมาต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป');
    } else if (inS && outS) {
      errors.push('ใส่ได้ช่องเดียว: "รับ" หรือ "จ่าย"');
    } else if (!inS && !outS) {
      errors.push('กรุณาใส่จำนวน "รับ" หรือ "จ่าย"');
    } else {
      type = inS ? 'in' : 'out';
      qty = toInt(inS || outS);
      if (!(qty > 0)) errors.push('จำนวนต้องเป็นจำนวนเต็มมากกว่า 0');
      else if (qty > 1000000) errors.push('จำนวนมากผิดปกติ กรุณาตรวจสอบ');
    }

    const po = String(draft.po || '').trim();
    const invoice = String(draft.invoice || '').trim();
    if (type === 'out' && po) errors.push('รายการจ่าย (ขาย) ไม่ต้องใส่เลขที่ใบสั่งผลิต ให้ใส่เลขที่ใบกำกับภาษี');
    if (type === 'in' && invoice) errors.push('รายการรับเข้า ไม่ต้องใส่เลขที่ใบกำกับภาษี ให้ใส่เลขที่ใบสั่งผลิต');

    if (errors.length) return { errors, warnings, entry: null };

    const entry = {
      id: draft.id || uid(),
      seq: draft.seq || 0,
      date: pd.iso,
      productId: product.id,
      type, qty,
      po: type === 'out' ? '' : po,
      invoice: type === 'out' ? invoice : '',
      note: String(draft.note || '').trim(),
      orderId: draft.orderId || ''
    };

    // warnings
    if (type === 'out' && invoice) {
      const same = data.entries.filter(e => e.id !== entry.id && e.type === 'out' &&
        e.invoice.toUpperCase() === invoice.toUpperCase());
      if (same.some(e => e.productId === entry.productId)) {
        warnings.push('ใบกำกับภาษีเลขที่ ' + invoice + ' ของเบอร์ ' + product.code + ' ถูกบันทึกไปแล้ว (อาจบันทึกซ้ำ)');
      }
    }
    if (type === 'out' && !invoice) warnings.push('ยังไม่ได้ใส่เลขที่ใบกำกับภาษี');
    if (type === 'open' && data.entries.some(e => e.id !== entry.id && e.productId === entry.productId && e.type === 'open')) {
      warnings.push('เบอร์ ' + product.code + ' มียอดยกมาอยู่แล้ว');
    }
    const today = o.today || todayIso();
    if (entry.date > today) warnings.push('วันที่ ' + formatDate(entry.date) + ' เป็นวันในอนาคต');

    const others = data.entries.filter(e => e.id !== entry.id);
    const before = findNegatives(others).find(n => n.productId === entry.productId);
    const after = findNegatives(others.concat([entry])).find(n => n.productId === entry.productId);
    if (after && !before) {
      warnings.push('ยอดคงเหลือเบอร์ ' + product.code + ' จะติดลบ (' + fmtNum(after.balance) + ') ในวันที่ ' + formatDate(after.date));
    }
    return { errors, warnings, entry };
  }

  /* ---------- summaries ---------- */
  /** Stock as of a date (inclusive) for every product: rows sorted by code + totals. */
  function stockSummary(data, asOfIso) {
    const rows = sortedProducts(data).map(p => {
      const qty = balanceAsOf(data.entries, p.id, asOfIso);
      return { productId: p.id, code: p.code, qty, cost: p.cost, value: Math.round(qty * p.cost * 100) / 100 };
    });
    const totalQty = rows.reduce((s, r) => s + r.qty, 0);
    const totalValue = Math.round(rows.reduce((s, r) => s + r.value, 0) * 100) / 100;
    return { asOf: asOfIso || '', rows, totalQty, totalValue };
  }

  function yearSummary(data, beYear) {
    return stockSummary(data, yearEndIso(beYear));
  }

  /** Movement totals of a product between two ISO dates inclusive. */
  function movement(entries, productId, fromIso, toIso) {
    let inQ = 0, outQ = 0;
    for (const e of entries) {
      if (e.productId !== productId || e.date < fromIso || e.date > toIso) continue;
      if (e.type === 'out') outQ += e.qty; else inQ += e.qty;
    }
    return { in: inQ, out: outQ };
  }

  function yearsInData(data, now) {
    const ys = new Set([beYearOf(todayIso(now))]);
    for (const e of data.entries) ys.add(beYearOf(e.date));
    return Array.from(ys).sort((a, b) => b - a);
  }

  /* ---------- production orders ---------- */
  function orderNumberValue(no) {
    const m = /^SH\s*0*(\d+)$/i.exec(String(no || '').trim());
    return m ? parseInt(m[1], 10) : null;
  }

  function formatOrderNo(n) {
    return 'SH' + String(n).padStart(3, '0');
  }

  function nextOrderNo(data) {
    let max = toInt(data.settings && data.settings.lastOrderBaseline) || 0;
    for (const o of data.orders) {
      const v = orderNumberValue(o.no);
      if (v !== null && v > max) max = v;
    }
    return formatOrderNo(max + 1);
  }

  function emptyOrder(data, now) {
    return {
      id: uid(),
      no: nextOrderNo(data),
      date: todayIso(now),
      orderedBy: (data.company && data.company.name) || '',
      lines: Array.from({ length: ORDER_ROWS }, () => ({ code: '', qty: null })),
      postedAt: ''
    };
  }

  /** draft: {id, no, date(text), orderedBy, lines:[{code, qty(text)}]} */
  function validateOrder(data, draft) {
    const errors = [];
    const warnings = [];
    const pd = parseDate(draft.date);
    if (!pd.ok) errors.push(pd.error);
    const no = String(draft.no || '').trim().toUpperCase();
    if (!no) errors.push('กรุณาใส่เลขที่ใบสั่งผลิต');
    else if (data.orders.some(o => o.id !== draft.id && o.no.toUpperCase() === no)) {
      errors.push('เลขที่ใบสั่งผลิต ' + no + ' มีอยู่แล้ว');
    }
    if (no && orderNumberValue(no) === null) warnings.push('เลขที่ใบสั่งผลิตปกติขึ้นต้นด้วย SH เช่น SH030');
    const lines = [];
    const seen = {};
    (draft.lines || []).slice(0, ORDER_ROWS).forEach((l, i) => {
      const code = normalizeCode(l.code);
      const qS = String(l.qty == null ? '' : l.qty).trim();
      if (!code && !qS) { lines.push({ code: '', qty: null }); return; }
      const qty = toInt(qS);
      if (!code) errors.push('แถว ' + (i + 1) + ': กรุณาใส่เบอร์โช้คอัพ');
      if (!(qty > 0)) errors.push('แถว ' + (i + 1) + ': จำนวนต้องเป็นจำนวนเต็มมากกว่า 0');
      if (code && seen[code]) warnings.push('เบอร์ ' + code + ' ซ้ำในแถว ' + seen[code] + ' และ ' + (i + 1));
      if (code) seen[code] = i + 1;
      lines.push({ code, qty: qty > 0 ? qty : null });
    });
    while (lines.length < ORDER_ROWS) lines.push({ code: '', qty: null });
    if (!lines.some(l => l.code)) errors.push('กรุณาใส่รายการอย่างน้อย 1 แถว');
    const unknown = lines.filter(l => l.code && !findProductByCode(data, l.code)).map(l => l.code);
    if (errors.length) return { errors, warnings, order: null, unknown };
    return {
      errors, warnings, unknown,
      order: {
        id: draft.id || uid(), no, date: pd.iso, orderedBy: String(draft.orderedBy || '').trim(),
        lines, postedAt: draft.postedAt || ''
      }
    };
  }

  function orderTotal(order) {
    return order.lines.reduce((s, l) => s + (l.code && l.qty ? l.qty : 0), 0);
  }

  /**
   * Build ledger "in" entries for an order (all products must exist).
   * Returns new data with old entries of this order replaced.
   */
  function postOrderToLedger(data, order, receiveIso) {
    const d = Object.assign({}, data);
    let seq = data.nextSeq;
    const newEntries = [];
    for (const l of order.lines) {
      if (!l.code || !l.qty) continue;
      const p = findProductByCode(data, l.code);
      if (!p) throw new Error('ยังไม่มีเบอร์ ' + l.code + ' ในรายการสินค้า');
      newEntries.push({
        id: uid() + newEntries.length, seq: seq++, date: receiveIso, productId: p.id, type: 'in',
        qty: l.qty, po: order.no, invoice: '', note: '', orderId: order.id
      });
    }
    d.entries = data.entries.filter(e => e.orderId !== order.id).concat(newEntries);
    d.nextSeq = seq;
    d.orders = data.orders.map(o => (o.id === order.id ? Object.assign({}, o, { postedAt: receiveIso }) : o));
    return d;
  }

  /* ---------- spreadsheet-style ledger helpers ---------- */

  /**
   * Parse a date typed in a grid cell. Besides "5-1-69" it accepts shortcuts
   * "5" (day only) and "5-6" (day-month); the missing parts come from baseIso.
   */
  function parseDateLoose(input, baseIso) {
    const s = String(input == null ? '' : input).trim();
    const base = partsOf(baseIso) || partsOf(todayIso());
    let m = /^(\d{1,2})$/.exec(s);
    if (m) {
      const iso = isoFromParts(base.y, base.m, +m[1]);
      return iso ? { ok: true, iso } : { ok: false, error: 'ไม่มีวันที่ ' + s + ' ในเดือนนี้' };
    }
    m = /^(\d{1,2})\s*[-/.]\s*(\d{1,2})$/.exec(s);
    if (m) {
      if (+m[2] < 1 || +m[2] > 12) return { ok: false, error: 'เดือนต้องอยู่ระหว่าง 1-12' };
      const iso = isoFromParts(base.y, +m[2], +m[1]);
      return iso ? { ok: true, iso } : { ok: false, error: 'ไม่มีวันที่ ' + s + ' ในปฏิทิน' };
    }
    return parseDate(s);
  }

  /**
   * Grid row (text typed by the user) -> entry.
   * row: {id, seq, orderId, note, type:'open'|'in'|'out', date, code, po, invoice, qty}
   * Returns {ok, entry, errors:{date|code|qty|type: message}, unknownCode}
   */
  function rowToEntry(data, row, opts) {
    const errors = {};
    const pd = parseDateLoose(row.date, opts && opts.baseIso);
    if (!pd.ok) errors.date = pd.error;
    const code = normalizeCode(row.code);
    let product = null;
    let unknownCode = '';
    if (!code) errors.code = 'กรุณาใส่เบอร์โช้คอัพ';
    else {
      product = findProductByCode(data, code);
      if (!product) { unknownCode = code; errors.code = 'ยังไม่มีเบอร์ ' + code + ' ในระบบ'; }
    }
    const qS = String(row.qty == null ? '' : row.qty).trim();
    const qty = toInt(qS);
    if (row.type === 'open') {
      if (!(qty >= 0)) errors.qty = 'ยอดยกมาต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป';
    } else if (qS === '') errors.qty = 'กรุณาใส่จำนวน';
    else if (!(qty > 0)) errors.qty = 'จำนวนต้องเป็นจำนวนเต็มมากกว่า 0';
    else if (qty > 1000000) errors.qty = 'จำนวนมากผิดปกติ กรุณาตรวจสอบ';
    if (!['open', 'in', 'out'].includes(row.type)) errors.type = 'ชนิดรายการไม่ถูกต้อง';
    const ok = Object.keys(errors).length === 0;
    return {
      ok, errors, unknownCode,
      entry: ok ? {
        id: row.id || uid(), seq: row.seq || 0, date: pd.iso, productId: product.id, type: row.type, qty,
        po: row.type === 'out' ? '' : String(row.po || '').trim(),
        invoice: row.type === 'out' ? String(row.invoice || '').trim() : '',
        note: String(row.note || ''), orderId: row.orderId || ''
      } : null
    };
  }

  /** Insert a new entry (gets the next seq) or replace an existing one by id. Returns new data. */
  function upsertEntry(data, entry) {
    const d = Object.assign({}, data);
    const old = data.entries.find(e => e.id === entry.id);
    if (old) {
      d.entries = data.entries.map(e => (e.id === entry.id ? Object.assign({}, entry, { seq: old.seq }) : e));
    } else {
      d.entries = data.entries.concat([Object.assign({}, entry, { seq: data.nextSeq })]);
      d.nextSeq = data.nextSeq + 1;
    }
    return d;
  }

  function removeEntry(data, id) {
    return Object.assign({}, data, { entries: data.entries.filter(e => e.id !== id) });
  }

  /** Non-blocking warnings per entry id: Map id -> {neg, dupInvoice, future} (only ids with a flag). */
  function entryFlags(data, today) {
    const t = today || todayIso();
    const bal = computeBalances(data.entries);
    const count = {};
    const key = e => e.productId + '|' + e.invoice.trim().toUpperCase();
    for (const e of data.entries) if (e.type === 'out' && e.invoice.trim()) count[key(e)] = (count[key(e)] || 0) + 1;
    const flags = new Map();
    for (const e of data.entries) {
      const f = {};
      if (bal.get(e.id) < 0) f.neg = true;
      if (e.date > t) f.future = true;
      if (e.type === 'out' && e.invoice.trim() && count[key(e)] > 1) f.dupInvoice = true;
      if (Object.keys(f).length) flags.set(e.id, f);
    }
    return flags;
  }

  /** Products that need attention now: negative, zero, or at/below `level`. */
  function stockAlerts(data, level) {
    const lv = toInt(level) >= 0 ? toInt(level) : 10;
    const out = { negative: [], zero: [], low: [] };
    for (const p of sortedProducts(data)) {
      const qty = balanceAsOf(data.entries, p.id);
      const row = { productId: p.id, code: p.code, qty };
      if (qty < 0) out.negative.push(row);
      else if (qty === 0) out.zero.push(row);
      else if (qty <= lv) out.low.push(row);
    }
    out.low.sort((a, b) => a.qty - b.qty);
    return out;
  }

  /** Product codes matching what was typed (ignores spaces/case); prefix matches first. */
  function searchProducts(data, text, limit) {
    const strip = s => normalizeCode(s).replace(/[\s-]/g, '');
    const q = strip(text);
    const list = sortedProducts(data);
    if (!q) return list.slice(0, limit || 8);
    const pre = [], mid = [];
    for (const p of list) {
      const c = strip(p.code);
      if (c.startsWith(q)) pre.push(p);
      else if (c.includes(q)) mid.push(p);
    }
    return pre.concat(mid).slice(0, limit || 8);
  }

  /** Months that have entries, newest first, as 'YYYY-MM'. */
  function monthsInData(data) {
    const set = new Set(data.entries.map(e => e.date.slice(0, 7)));
    return Array.from(set).sort().reverse();
  }

  function monthLabel(ym) {
    const m = /^(\d{4})-(\d{2})$/.exec(ym || '');
    return m ? THAI_MONTHS[+m[2] - 1] + ' ' + (+m[1] + BE_OFFSET) : '';
  }

  /** Index of the next editable column from `from` in direction dir (+1/-1), or -1. */
  function nextEditable(editable, from, dir) {
    for (let c = from + dir; c >= 0 && c < editable.length; c += dir) if (editable[c]) return c;
    return -1;
  }

  /** Undo/redo stack of data snapshots. */
  function createHistory(limit) {
    const L = limit || 100;
    const undo = [];
    const redo = [];
    return {
      push(snapshot) { undo.push(snapshot); if (undo.length > L) undo.shift(); redo.length = 0; },
      undo(current) { if (!undo.length) return null; redo.push(current); return undo.pop(); },
      redo(current) { if (!redo.length) return null; undo.push(current); return redo.pop(); },
      get canUndo() { return undo.length > 0; },
      get canRedo() { return redo.length > 0; },
      clear() { undo.length = 0; redo.length = 0; }
    };
  }

  const api = {
    SCHEMA, ORDER_ROWS, THAI_MONTHS, DEFAULT_COMPANY, DEFAULT_TAX_ID, BE_OFFSET,
    uid, normalizeCode, toInt, toMoney, fmtNum, fmtMoney,
    parseDate, formatDate, formatDateLong, beYearOf, todayIso, yearEndIso,
    createEmptyData, migrate,
    findProductByCode, validateProduct, sortedProducts, codeParts, codeGroup, compareCodes, groupSummary,
    compareEntries, sortEntries, computeBalances, balanceAsOf, findNegatives, validateEntry,
    stockSummary, yearSummary, movement, yearsInData,
    orderNumberValue, formatOrderNo, nextOrderNo, emptyOrder, validateOrder, orderTotal, postOrderToLedger,
    parseDateLoose, rowToEntry, upsertEntry, removeEntry, entryFlags, stockAlerts, searchProducts,
    monthsInData, monthLabel, nextEditable, createHistory
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Core = api;
})(typeof window !== 'undefined' ? window : globalThis);
