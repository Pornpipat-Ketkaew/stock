/* app.js — renderer UI. Business rules live in core.js (window.Core). */
(function () {
  'use strict';
  const C = window.Core;

  /* Browser preview fallback (no Electron): keeps data in localStorage. */
  if (!window.api) {
    const KEY = 'stock-dev-data';
    window.api = {
      load: async () => ({ text: localStorage.getItem(KEY), recovered: false, corrupt: false }),
      save: async (t) => { localStorage.setItem(KEY, t); return { ok: true }; },
      info: async () => ({ dataFile: '(browser) localStorage', dataDir: '-', backupDir: '-', version: 'dev' }),
      openFolder: async () => ({ ok: false }), changeFolder: async () => ({ ok: false, canceled: true }),
      backup: async () => ({ ok: false, canceled: true }), pickRestore: async () => ({ ok: false, canceled: true }),
      safetyCopy: async () => ({ ok: true }), excelLedger: async () => ({ ok: false, error: 'ใช้ได้เฉพาะในโปรแกรม' }),
      excelOrder: async () => ({ ok: false, error: 'ใช้ได้เฉพาะในโปรแกรม' }),
      print: async () => { window.print(); return { ok: true }; }, onCloseRequest: () => {}, closeOk: () => {}, closeAck: () => {}
    };
  }
  const api = window.api;

  /* ---------- state ---------- */
  let D = C.createEmptyData();
  let saveBlocked = false; // true when the data file was unreadable and nothing was recovered
  const history = C.createHistory(100);
  const UI = {
    tab: 'home',
    lg: { product: '', month: '', q: '', drafts: [], pinned: [], active: { key: null, c: 0 }, edit: null, err: null, nextDraft: 1 },
    products: { editing: null, msgs: null },
    orders: { currentId: null, draft: null, dirty: false, msgs: null },
    summary: { mode: 'year', year: C.beYearOf(C.todayIso()), hideZero: false }
  };

  /* ---------- utils ---------- */
  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const view = () => $('#view');
  const productById = id => D.products.find(p => p.id === id);
  const lastYearEnd = () => C.formatDate(C.yearEndIso(C.beYearOf(C.todayIso()) - 1));
  const ICON = {
    undo: '<svg viewBox="0 0 24 24"><path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3"/></svg>',
    redo: '<svg viewBox="0 0 24 24"><path d="m15 14 5-5-5-5M20 9H9a5 5 0 0 0 0 10h3"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
    excel: '<svg viewBox="0 0 24 24"><path d="M4 4h16v16H4zM9 9l6 6M15 9l-6 6"/></svg>',
    print: '<svg viewBox="0 0 24 24"><path d="M7 9V3h10v6M7 18H4v-8h16v8h-3M7 14h10v7H7z"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>'
  };

  function toast(text, kind) {
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = text;
    const box = $('#toasts');
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => el.remove(), kind === 'err' ? 9000 : 4000);
  }

  /* ---------- dialog ---------- */
  let dlgResolve = null;
  /** ask({title, html, buttons:[{label, value, cls, focus}]}) -> Promise<{action, fields}> ; Esc = action null */
  function ask(opts) {
    const dlg = $('#dlg');
    $('#dlgTitle').textContent = opts.title || '';
    $('#dlgBody').innerHTML = opts.html || '';
    const bwrap = $('#dlgButtons');
    bwrap.innerHTML = '';
    const buttons = opts.buttons || [{ label: 'ตกลง', value: 'ok', cls: 'primary' }];
    buttons.forEach((b, i, arr) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ' + (b.cls || '');
      btn.textContent = b.label;
      btn.addEventListener('click', () => finish(b.value));
      bwrap.appendChild(btn);
      if (b.focus || (i === arr.length - 1 && !arr.some(x => x.focus))) setTimeout(() => btn.focus(), 0);
    });
    function finish(action) {
      const fields = {};
      $$('#dlgBody [name]').forEach(el => { fields[el.name] = el.value; });
      const r = dlgResolve; dlgResolve = null;
      dlg.close();
      if (r) r({ action, fields });
    }
    return new Promise(resolve => {
      dlgResolve = resolve;
      // `close` fires asynchronously; ignore a late event from the previous dialog
      dlg.onclose = () => { if (dlg.open) return; if (dlgResolve) { const r = dlgResolve; dlgResolve = null; r({ action: null, fields: {} }); } };
      dlg.showModal();
      const first = $('#dlgBody input, #dlgBody textarea, #dlgBody select');
      if (first) setTimeout(() => { first.focus(); if (first.select) first.select(); }, 0);
      $('#dlgBody').onkeydown = e => {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
          e.preventDefault();
          const p = buttons.find(b => b.cls && b.cls.includes('primary'));
          if (p) finish(p.value);
        }
      };
    });
  }

  async function confirmBox(title, html, okLabel, danger) {
    const r = await ask({ title, html, buttons: [
      { label: 'ยกเลิก', value: 'cancel', focus: !!danger },
      { label: okLabel || 'ตกลง', value: 'ok', cls: danger ? 'danger-solid' : 'primary', focus: !danger }
    ] });
    return r.action === 'ok';
  }

  function listHtml(items) {
    return '<ul>' + items.map(i => '<li>' + esc(i) + '</li>').join('') + '</ul>';
  }

  /* ---------- saving & undo ---------- */
  let saveChain = Promise.resolve();
  function setSaveState(text, cls) {
    const el = $('#saveState');
    el.textContent = text;
    el.className = 'save-state ' + (cls || '');
  }

  function persist() {
    if (saveBlocked) { setSaveState('ยังไม่บันทึก (ไฟล์ข้อมูลมีปัญหา)', 'err'); return saveChain; }
    const text = JSON.stringify(D, null, 1);
    setSaveState('กำลังบันทึก…', 'busy');
    saveChain = saveChain.then(() => api.save(text)).then(r => {
      if (r && r.ok) setSaveState('บันทึกอัตโนมัติแล้ว', 'ok');
      else {
        setSaveState('บันทึกไม่สำเร็จ!', 'err');
        showFatal('บันทึกข้อมูลไม่สำเร็จ: ' + ((r && r.error) || '') + ' — ตรวจสอบโฟลเดอร์เก็บข้อมูลในหน้า "ตั้งค่า" แล้วลองใหม่');
      }
    }).catch(err => {
      setSaveState('บันทึกไม่สำเร็จ!', 'err');
      showFatal('บันทึกข้อมูลไม่สำเร็จ: ' + err);
    });
    return saveChain;
  }

  /** Every change to the data goes through here: remembers the previous state for Ctrl+Z, then saves. */
  function commitData(newData) {
    history.push(JSON.stringify(D));
    D = newData;
    refreshDatalist();
    persist();
  }

  function applySnapshot(text, label) {
    D = C.migrate(JSON.parse(text));
    if (!UI.orders.dirty) UI.orders.draft = null;
    UI.lg.pinned = UI.lg.pinned.filter(id => D.entries.some(e => e.id === id));
    refreshDatalist();
    persist();
    render();
    toast(label);
  }

  function undo() {
    if (UI.lg.edit) cancelEdit();
    const prev = history.undo(JSON.stringify(D));
    if (prev === null) { toast('ไม่มีอะไรให้ย้อนกลับ'); return; }
    applySnapshot(prev, 'ย้อนกลับแล้ว (Ctrl+Y = ทำซ้ำ)');
  }

  function redo() {
    const next = history.redo(JSON.stringify(D));
    if (next === null) { toast('ไม่มีอะไรให้ทำซ้ำ'); return; }
    applySnapshot(next, 'ทำซ้ำแล้ว');
  }

  function showFatal(text) {
    const el = $('#fatal');
    el.textContent = text;
    el.hidden = !text;
  }

  function refreshDatalist() {
    $('#productCodes').innerHTML = C.sortedProducts(D).map(p => '<option value="' + esc(p.code) + '"></option>').join('');
    $('#brandCompany').textContent = D.company.name;
  }

  /* ---------- navigation ---------- */
  async function switchTab(tab) {
    if (tab === UI.tab) return true;
    if (!(await leaveGuard())) return false;
    if (UI.tab === 'ledger') UI.lg.pinned = []; // re-sort new rows by date next time
    UI.tab = tab;
    render();
    view().focus();
    return true;
  }

  /** Returns false if the user wants to stay (unsaved edits). */
  async function leaveGuard(closing) {
    if (UI.tab === 'ledger' && UI.lg.edit) {
      if (!(await commitEdit(null))) {
        if (!(await confirmBox('ช่องที่กำลังแก้ไขยังไม่ถูกต้อง', '<p>' + esc((UI.lg.err && UI.lg.err.msg) || '') + '</p><p>ต้องการทิ้งการแก้ไขช่องนี้หรือไม่?</p>', 'ทิ้งการแก้ไข', true))) return false;
        cancelEdit();
      }
    }
    if (closing) {
      const open = UI.lg.drafts.filter(d => d.touched);
      if (open.length && !(await confirmBox('มีแถวที่กรอกไม่ครบ', '<p>มี ' + open.length + ' แถวในสมุดสต็อกที่ยังกรอกไม่ครบ (ยังไม่ถูกบันทึก) ต้องการปิดโปรแกรมเลยหรือไม่?</p>', 'ปิดโดยไม่บันทึกแถวนั้น', true))) {
        UI.tab !== 'ledger' && (UI.tab = 'ledger', render());
        return false;
      }
    }
    if (UI.tab === 'orders' && UI.orders.dirty) {
      const r = await ask({ title: 'ใบสั่งผลิตยังไม่ได้บันทึก', html: '<p>มีการแก้ไขใบสั่งผลิตที่ยังไม่ได้บันทึก</p>', buttons: [
        { label: 'ยกเลิก', value: 'cancel' }, { label: 'ไม่บันทึก', value: 'discard', cls: 'danger' },
        { label: 'บันทึก', value: 'save', cls: 'primary', focus: true }] });
      if (r.action === 'save') return saveOrder(true);
      if (r.action === 'discard') { UI.orders.dirty = false; UI.orders.draft = null; return true; }
      return false;
    }
    if (UI.tab === 'products' && UI.products.editing && rowHasInput()) {
      const ok = await confirmBox('ยังไม่ได้บันทึกแถวที่กำลังแก้ไข', '<p>ต้องการทิ้งข้อมูลในแถวนี้หรือไม่?</p>', 'ทิ้งข้อมูล', true);
      if (!ok) return false;
    }
    UI.products.editing = null; UI.products.msgs = null;
    return true;
  }

  function rowHasInput() {
    const tr = $('#prodTable tr.editing');
    if (!tr) return false;
    if (UI.products.editing && UI.products.editing.id !== 'new') return true;
    return $$('input', tr).some(i => i.name !== 'odate' && i.value.trim());
  }

  function render() {
    closeCombo();
    $$('#nav button').forEach(b => { if (b.dataset.tab === UI.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    const r = { home: renderHome, ledger: renderLedger, products: renderProducts, orders: renderOrders, summary: renderSummary, settings: renderSettings }[UI.tab];
    view().innerHTML = r();
    afterRender();
  }

  function afterRender() {
    if (UI.tab === 'ledger') { afterLedgerRender(); return; }
    const ed = $('tr.editing [data-autofocus]') || $('[data-autofocus]');
    if (ed) { ed.focus(); if (ed.select) ed.select(); }
    if (UI.tab === 'settings') fillSettingsInfo();
  }

  function pageHead(title, sub) {
    return '<div class="page-head"><h1>' + esc(title) + '</h1>' + (sub ? '<span class="sub">' + esc(sub) + '</span>' : '') + '</div>';
  }

  function printHead(title, sub) {
    return '<div class="print-only print-head"><h1>' + esc(title) + '</h1><div>ชื่อสถานประกอบการ ' + esc(D.company.name) +
      ' &nbsp; เลขประจำตัวผู้เสียภาษีอากร ' + esc(D.company.taxId) + '</div>' + (sub ? '<div><b>' + esc(sub) + '</b></div>' : '') +
      '<div class="printed">พิมพ์เมื่อ ' + C.formatDateLong(C.todayIso()) + '</div></div>';
  }

  /* =====================================================================
   * HOME
   * ===================================================================== */
  function renderHome() {
    const sum = C.stockSummary(D);
    const al = C.stockAlerts(D, D.settings.lowStockLevel);
    const attention = al.negative.length + al.zero.length + al.low.length;
    let h = pageHead('หน้าแรก', C.formatDateLong(C.todayIso()));
    h += '<div class="quick"><button class="btn big recv" data-act="quick-recv">' + ICON.plus + ' บันทึกรับ</button>' +
      '<button class="btn big sale" data-act="quick-sale">' + ICON.plus + ' บันทึกจ่าย</button>' +
      '<button class="btn big" data-act="quick-order">' + ICON.plus + ' ใบสั่งผลิตใหม่</button></div>';
    if (!D.products.length) {
      h += '<div class="card empty"><h2>เริ่มต้นใช้งาน</h2><p>ยังไม่มีเบอร์โช้คอัพในระบบ เพิ่มเบอร์พร้อมยอดยกมาก่อน แล้วค่อยบันทึกรับ/จ่ายในสมุดสต็อก</p>' +
        '<button class="btn primary" data-act="goto-products">ไปเพิ่มเบอร์โช้คอัพ</button></div>';
      return h;
    }
    h += '<div class="kpis">' +
      '<div class="kpi"><div class="label">เบอร์โช้คอัพทั้งหมด</div><div class="value">' + C.fmtNum(D.products.length) + '</div></div>' +
      '<div class="kpi"><div class="label">คงเหลือรวม (ตัว)</div><div class="value">' + C.fmtNum(sum.totalQty) + '</div></div>' +
      '<div class="kpi"><div class="label">มูลค่าคงเหลือ (บาท)</div><div class="value">' + C.fmtMoney(sum.totalValue) + '</div></div>' +
      '<div class="kpi"><div class="label">ต้องดูแล</div><div class="value' + (attention ? ' sale' : '') + '">' + attention + ' เบอร์</div></div></div>';
    h += '<div class="home-cols"><div class="card"><h2>สินค้าที่ต้องดูแล</h2>';
    if (!attention) h += '<p class="hint">ทุกเบอร์มีของมากกว่า ' + D.settings.lowStockLevel + ' ตัว</p>';
    else {
      h += '<ul class="alert-list">';
      const item = (r, cls, label) => '<li><button data-act="goto-product" data-id="' + esc(r.productId) + '"><span class="dot ' + cls + '"></span><span class="code">' +
        esc(r.code) + '</span><span class="hint">' + label + '</span><span class="q">' + C.fmtNum(r.qty) + '</span></button></li>';
      al.negative.forEach(r => { h += item(r, 'neg', 'ติดลบ'); });
      al.zero.forEach(r => { h += item(r, 'zero', 'หมด'); });
      al.low.forEach(r => { h += item(r, 'low', 'ใกล้หมด'); });
      h += '</ul>';
    }
    h += '</div><div class="card"><h2>บันทึกล่าสุด</h2>';
    const recent = D.entries.slice().sort((a, b) => (b.seq || 0) - (a.seq || 0)).slice(0, 8);
    if (!recent.length) h += '<p class="hint">ยังไม่มีรายการ</p>';
    else {
      h += '<table class="grid"><tbody>' + recent.map(e => {
        const p = productById(e.productId);
        const t = e.type === 'out' ? '<span class="tag sale">จ่าย</span>' : e.type === 'in' ? '<span class="tag recv">รับ</span>' : '<span class="tag">ยกมา</span>';
        return '<tr><td>' + C.formatDate(e.date) + '</td><td>' + t + '</td><td>' + esc(p ? p.code : '') + '</td><td class="n">' + C.fmtNum(e.qty) + '</td></tr>';
      }).join('') + '</tbody></table>';
    }
    h += '</div></div>';
    return h;
  }

  /* =====================================================================
   * LEDGER — spreadsheet-style grid
   * ===================================================================== */
  const COLS = [
    { k: 'date', label: 'วันที่' },
    { k: 'code', label: 'เบอร์โช้คอัพ' },
    { k: 'doc', label: 'เลขที่เอกสาร' },
    { k: 'in', label: 'รับ/ตัว', n: true },
    { k: 'out', label: 'จ่าย/ตัว', n: true },
    { k: 'bal', label: 'คงเหลือ', n: true }
  ];
  const G = UI.lg;
  let gridRows = [];
  let busy = false;

  /** Grid column -> entry field. The document column holds the PO no. on รับ rows and the tax invoice no. on จ่าย rows. */
  const fieldOf = (k, row) => (k === 'out' || k === 'in' ? 'qty' : k === 'doc' ? (row && row.type === 'out' ? 'invoice' : 'po') : k);
  function canEdit(row, k) {
    if (k === 'date' || k === 'code') return true;
    if (k === 'doc') return row.type === 'in' || row.type === 'out';
    if (k === 'out') return row.type === 'out';
    if (k === 'in') return row.type === 'in' || row.type === 'open';
    return false;
  }
  const editableCols = row => COLS.map(c => canEdit(row, c.k));
  function naMessage(row, k) {
    if (k === 'bal') return 'ยอดคงเหลือคำนวณให้อัตโนมัติ';
    if (k === 'doc') return 'แถวยอดยกมาไม่มีเลขที่เอกสาร';
    if (k === 'out') return 'แถวนี้เป็นรับ ถ้าจะบันทึกจ่าย กดปุ่ม "+ จ่าย"';
    if (k === 'in') return 'แถวนี้เป็นจ่าย ถ้าจะบันทึกรับ กดปุ่ม "+ รับ"';
    return '';
  }

  function entryVM(e, fresh) {
    const p = productById(e.productId);
    return {
      key: 'e:' + e.id, id: e.id, type: e.type, fresh, date: C.formatDate(e.date), iso: e.date, code: p ? p.code : '?',
      productId: e.productId, po: e.po, invoice: e.invoice, qty: String(e.qty), seq: e.seq, orderId: e.orderId, note: e.note
    };
  }
  function draftVM(d) {
    const p = C.findProductByCode(D, d.code);
    return Object.assign({}, d, { key: d.key, draft: d, fresh: true, productId: p ? p.id : '' });
  }

  function passFilter(e) {
    if (G.product && e.productId !== G.product) return false;
    if (G.month && e.date.slice(0, 7) !== G.month) return false;
    const q = G.q.trim().toUpperCase();
    if (q) {
      const p = productById(e.productId);
      if (![(p && p.code) || '', e.po, e.invoice].join(' ').toUpperCase().includes(q)) return false;
    }
    return true;
  }

  function computeRows() {
    const pin = new Set(G.pinned);
    const base = C.sortEntries(D.entries).filter(e => !pin.has(e.id) && passFilter(e)).map(e => entryVM(e, false));
    const pins = G.pinned.map(id => D.entries.find(e => e.id === id)).filter(Boolean).map(e => entryVM(e, true));
    gridRows = base.concat(pins, G.drafts.map(draftVM));
    return gridRows;
  }

  const rowIndex = key => gridRows.findIndex(r => r.key === key);
  const activeRow = () => gridRows[rowIndex(G.active.key)] || null;

  function cellRaw(row, k) {
    if (k === 'out' || k === 'in') return row.qty || '';
    if (k === 'doc') return (row.type === 'out' ? row.invoice : row.po) || '';
    return row[k] || '';
  }

  function cellHtml(row, k, bal, flags) {
    const f = flags || {};
    if (k === 'date') return row.date ? esc(row.date) : '<span class="placeholder">วันที่</span>';
    if (k === 'code') return row.code ? esc(row.code) : '<span class="placeholder">พิมพ์เบอร์…</span>';
    if (k === 'doc') {
      if (row.type === 'open') return '<span class="open-label">ยอดยกมา</span>';
      const v = row.type === 'out' ? row.invoice : row.po;
      const lbl = row.type === 'out' ? 'ใบกำกับ' : 'ใบสั่งผลิต';
      if (!v) return row.draft ? '<span class="placeholder">' + (row.type === 'out' ? 'เลขที่ใบกำกับภาษี' : 'เลขที่ใบสั่งผลิต') + '</span>' : '';
      return '<span class="doc-kind">' + lbl + '</span>' + esc(v) + (f.dupInvoice ? ' <span class="tag warn" title="เลขที่ใบกำกับภาษีซ้ำกับแถวอื่นของเบอร์เดียวกัน">ซ้ำ?</span>' : '');
    }
    if (k === 'out') return row.type === 'out' ? (row.qty ? C.fmtNum(+row.qty) : '<span class="placeholder">จำนวน</span>') : '';
    if (k === 'in') return row.type !== 'out' ? (row.qty ? C.fmtNum(+row.qty) : '<span class="placeholder">จำนวน</span>') : '';
    if (k === 'bal') return bal === undefined ? '' : C.fmtNum(bal);
    return '';
  }

  function gridBodyHtml() {
    const bal = C.computeBalances(D.entries);
    const flags = C.entryFlags(D);
    if (!gridRows.length) {
      return '<tr class="empty-row"><td colspan="' + (COLS.length + 2) + '">' + (D.entries.length ? 'ไม่มีรายการตามตัวกรองนี้' :
        'ยังไม่มีรายการ — กดปุ่ม <b>+ รับ</b> หรือ <b>+ จ่าย</b> ด้านบนเพื่อเริ่มบันทึก') + '</td></tr>';
    }
    return gridRows.map((row, r) => {
      const b = row.id ? bal.get(row.id) : undefined;
      const f = row.id ? flags.get(row.id) : null;
      let tr = '<tr class="' + row.type + (row.draft ? ' draft' : '') + '" data-key="' + esc(row.key) + '">';
      tr += '<td class="rn">' + (row.draft ? '<span class="tag warn">ใหม่</span>' : r + 1) + '</td>';
      COLS.forEach((c, ci) => {
        const cls = [];
        if (c.n) cls.push('n');
        if (!canEdit(row, c.k)) cls.push(c.k === 'bal' ? 'ro' : 'na');
        if (c.k === 'out') cls.push('qty-out');
        if (c.k === 'in') cls.push('qty-in');
        if (c.k === 'bal') { cls.push('bal'); if (b < 0) cls.push('neg'); }
        if (c.k === 'date' && f && f.future) cls.push('flag');
        tr += '<td class="' + cls.join(' ') + '" data-c="' + ci + '"' + (c.k === 'date' && f && f.future ? ' title="วันที่อยู่ในอนาคต"' : '') + '>' + cellHtml(row, c.k, b, f) + '</td>';
      });
      tr += '<td class="del noprint"><button class="btn ghost icon sm row-del" data-act="row-del" data-key="' + esc(row.key) + '" aria-label="ลบแถวนี้" title="ลบแถว">' + ICON.trash + '</button></td></tr>';
      return tr;
    }).join('');
  }

  function filterLabel() {
    const parts = [];
    if (G.product) parts.push('เบอร์ ' + ((productById(G.product) || {}).code || ''));
    if (G.month) parts.push('เดือน ' + C.monthLabel(G.month));
    if (G.q) parts.push('ค้นหา "' + G.q + '"');
    return parts.join(' · ') || 'ทุกรายการ';
  }

  function renderLedger() {
    const products = C.sortedProducts(D);
    const months = C.monthsInData(D);
    const cur = C.todayIso().slice(0, 7);
    if (!months.includes(cur)) months.unshift(cur);
    computeRows();
    let h = '<div class="ledger-page"><div class="page-head"><h1>สมุดสต็อก</h1><span class="sub">ทุกเบอร์ในตารางเดียว เรียงตามวันที่ · บันทึกอัตโนมัติ</span>' +
      '<span class="spacer" style="flex:1"></span><div class="head-tools noprint">' +
      '<button class="btn ghost icon" data-act="undo" title="ย้อนกลับ (Ctrl+Z)" aria-label="ย้อนกลับ"' + (history.canUndo ? '' : ' disabled') + '>' + ICON.undo + '</button>' +
      '<button class="btn ghost icon" data-act="redo" title="ทำซ้ำ (Ctrl+Y)" aria-label="ทำซ้ำ"' + (history.canRedo ? '' : ' disabled') + '>' + ICON.redo + '</button>' +
      '<button class="btn" data-act="excel-ledger">' + ICON.excel + ' เปิดใน Excel</button>' +
      '<button class="btn" data-act="print">' + ICON.print + ' พิมพ์</button></div></div>';
    h += '<div class="toolbar">';
    h += '<button class="btn recv" data-act="add-in" title="กรอก: วันที่ เบอร์ เลขที่ใบสั่งผลิต จำนวนรับ" ' + (products.length ? '' : 'disabled') + '>' + ICON.plus + ' รับ</button>';
    h += '<button class="btn sale" data-act="add-out" title="กรอก: วันที่ เบอร์ เลขที่ใบกำกับภาษี จำนวนจ่าย" ' + (products.length ? '' : 'disabled') + '>' + ICON.plus + ' จ่าย</button>';
    h += '<button class="btn ghost" data-act="add-open" ' + (products.length ? '' : 'disabled') + '>' + ICON.plus + ' ยอดยกมา</button>';
    h += '<span class="sep"></span>';
    h += '<label class="field"><span>เบอร์</span><select data-filter="product"><option value="">ทุกเบอร์</option>' +
      products.map(p => '<option value="' + esc(p.id) + '"' + (G.product === p.id ? ' selected' : '') + '>' + esc(p.code) + '</option>').join('') + '</select></label>';
    h += '<label class="field"><span>เดือน</span><select data-filter="month"><option value="">ทุกเดือน</option>' +
      months.map(m => '<option value="' + m + '"' + (G.month === m ? ' selected' : '') + '>' + C.monthLabel(m) + '</option>').join('') + '</select></label>';
    h += '<label class="field"><span>ค้นหา</span><input data-filter="q" value="' + esc(G.q) + '" placeholder="เลขที่เอกสาร" size="10"></label>';
    h += '</div>';
    if (!products.length) {
      h += '<div class="card empty">ยังไม่มีเบอร์โช้คอัพในระบบ<br><br><button class="btn primary" data-act="goto-products">ไปเพิ่มเบอร์โช้คอัพก่อน</button></div></div>';
      return h;
    }
    const negs = C.findNegatives(D.entries);
    if (negs.length) {
      h += '<div class="banner err" role="alert">ยอดคงเหลือติดลบ: ' + negs.map(n =>
        '<b>' + esc((productById(n.productId) || {}).code) + '</b> (' + C.fmtNum(n.balance) + ' เมื่อ ' + C.formatDate(n.date) + ')').join(', ') +
        ' — ลืมบันทึกรับเข้า หรือพิมพ์จำนวนผิด?</div>';
    }
    h += printHead('สมุดสต็อก', filterLabel());
    h += '<div class="sheet-wrap" id="sheetWrap"><table class="sheet" id="sheet" role="grid" tabindex="0" aria-label="สมุดสต็อก ใช้ลูกศรเลื่อน Enter เพื่อแก้ไข">' +
      '<colgroup><col style="width:56px"><col style="width:13%"><col style="width:20%"><col style="width:25%"><col style="width:12%"><col style="width:12%"><col style="width:12%"><col style="width:56px"></colgroup>' +
      '<thead><tr><th class="rn">#</th>' + COLS.map(c => '<th' + (c.n ? ' class="n"' : '') + '>' + c.label + '</th>').join('') + '<th class="del noprint"></th></tr></thead>' +
      '<tbody id="sheetBody">' + gridBodyHtml() + '</tbody></table></div>';
    h += '<div class="statusbar noprint"><div class="msg" id="gridMsg" role="status" aria-live="polite"></div><div class="bal-info" id="balInfo"></div></div>';
    h += '</div>';
    return h;
  }

  function refreshGrid() {
    computeRows();
    const body = $('#sheetBody');
    if (!body) { render(); return; }
    body.innerHTML = gridBodyHtml();
    // banner / undo buttons may change: cheap enough to refresh the whole toolbar state
    const u = $('[data-act="undo"]'); if (u) u.disabled = !history.canUndo;
    const r = $('[data-act="redo"]'); if (r) r.disabled = !history.canRedo;
    const negs = C.findNegatives(D.entries);
    const banner = $('.ledger-page .banner.err');
    if ((negs.length > 0) !== !!banner) { render(); return; }
    if (banner) banner.innerHTML = 'ยอดคงเหลือติดลบ: ' + negs.map(n => '<b>' + esc((productById(n.productId) || {}).code) + '</b> (' + C.fmtNum(n.balance) + ' เมื่อ ' + C.formatDate(n.date) + ')').join(', ') + ' — ลืมบันทึกรับเข้า หรือพิมพ์จำนวนผิด?';
    paintActive();
  }

  function afterLedgerRender() {
    if (G.active.key && rowIndex(G.active.key) < 0) G.active.key = null;
    if (!G.active.key && gridRows.length) G.active = { key: gridRows[gridRows.length - 1].key, c: 0 };
    paintActive();
    const sheet = $('#sheet');
    if (sheet && !G.edit) sheet.focus({ preventScroll: true });
    if (G.edit) { const e = G.edit; G.edit = null; startEdit(e.text, e.caretEnd); }
  }

  function activeTd() {
    const tr = $('#sheetBody tr[data-key="' + CSS.escape(G.active.key || '') + '"]');
    return tr ? $('td[data-c="' + G.active.c + '"]', tr) : null;
  }

  function paintActive() {
    $$('#sheetBody td.active').forEach(td => { td.classList.remove('active'); td.removeAttribute('aria-selected'); });
    $$('#sheetBody tr.has-active').forEach(tr => tr.classList.remove('has-active'));
    const td = activeTd();
    if (td) {
      td.classList.add('active');
      td.setAttribute('aria-selected', 'true');
      td.parentElement.classList.add('has-active');
      if (G.err && G.err.key === G.active.key && G.err.c === G.active.c) td.classList.add('cell-err');
      td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    updateStatus();
  }

  function updateStatus(msg) {
    const m = $('#gridMsg');
    if (!m) return;
    if (G.err) { m.className = 'msg err'; m.textContent = G.err.msg; }
    else if (msg) { m.className = 'msg'; m.textContent = msg; }
    else {
      m.className = 'msg';
      m.innerHTML = '<span class="keys"><span><kbd>Enter</kbd> แก้ไข / ไปช่องถัดไป</span><span><kbd>←</kbd><kbd>↑</kbd><kbd>↓</kbd><kbd>→</kbd> เลื่อน</span>' +
        '<span><kbd>Esc</kbd> ยกเลิก</span><span><kbd>Ctrl</kbd>+<kbd>Z</kbd> ย้อนกลับ</span></span>';
    }
    const row = activeRow();
    const info = $('#balInfo');
    if (info) {
      const p = row && row.productId && productById(row.productId);
      info.textContent = p ? p.code + ' คงเหลือล่าสุด ' + C.fmtNum(C.balanceAsOf(D.entries, p.id)) + ' ตัว' : '';
    }
  }

  function setErr(key, c, msg) {
    G.err = { key, c, msg };
    const td = activeTd();
    if (td) td.classList.add('cell-err');
    updateStatus();
  }

  function clearErr() {
    G.err = null;
    $$('#sheetBody td.cell-err').forEach(td => td.classList.remove('cell-err'));
  }

  function select(key, c) {
    if (!key) return;
    G.active = { key, c: Math.max(0, Math.min(COLS.length - 1, c)) };
    clearErr();
    paintActive();
  }

  function move(dr, dc) {
    const r = rowIndex(G.active.key);
    if (r < 0) { if (gridRows.length) select(gridRows[0].key, 0); return; }
    const nr = Math.max(0, Math.min(gridRows.length - 1, r + dr));
    select(gridRows[nr].key, G.active.c + dc);
  }

  /* ---- editing ---- */
  function startEdit(text, caretEnd) {
    const row = activeRow();
    if (!row) return;
    const k = COLS[G.active.c].k;
    if (!canEdit(row, k)) { updateStatus(naMessage(row, k)); return; }
    const td = activeTd();
    if (!td) return;
    G.edit = { key: row.key, c: G.active.c };
    td.classList.add('editing');
    td.innerHTML = '<input id="cellEditor" class="cell-input" autocomplete="off" spellcheck="false"' +
      (k === 'out' || k === 'in' ? ' inputmode="numeric"' : '') + ' aria-label="' + esc(COLS[G.active.c].label) + '">';
    const input = $('#cellEditor');
    input.value = text != null ? text : cellRaw(row, k);
    input.focus();
    if (text != null || caretEnd) input.setSelectionRange(input.value.length, input.value.length);
    else input.select();
    if (k === 'code') openCombo(input);
    updateStatus(k === 'date' ? 'พิมพ์วันที่ เช่น 5-6-69 หรือพิมพ์แค่วัน เช่น 5 (ใช้เดือน/ปีเดิม)' :
      k === 'code' ? 'พิมพ์บางส่วนของเบอร์ แล้วเลือกจากรายการด้วยลูกศร ↑↓ และ Enter' : '');
  }

  function cancelEdit() {
    if (!G.edit) return;
    const row = gridRows[rowIndex(G.edit.key)];
    G.edit = null;
    clearErr();
    closeCombo();
    if (row && row.draft && !row.draft.touched) { dropDraft(row.key); return; }
    refreshGrid();
    const s = $('#sheet'); if (s) s.focus({ preventScroll: true });
  }

  function dropDraft(key) {
    const i = rowIndex(key);
    G.drafts = G.drafts.filter(d => d.key !== key);
    computeRows();
    const prev = gridRows[Math.min(i, gridRows.length) - 1];
    if (prev) G.active.key = prev.key;
    refreshGrid();
    const s = $('#sheet'); if (s) s.focus({ preventScroll: true });
  }

  /** Apply the typed value to the row. Returns true if accepted. */
  async function applyCell(row, field, raw) {
    const value = String(raw == null ? '' : raw);
    if (field === 'code' && value.trim() && !C.findProductByCode(D, value)) {
      const p = await askCreateProduct(C.normalizeCode(value));
      if (!p) { setErr(row.key, G.active.c, 'ยังไม่มีเบอร์ ' + C.normalizeCode(value) + ' — เลือกเบอร์จากรายการ หรือเพิ่มเป็นเบอร์ใหม่'); return false; }
      commitData(Object.assign({}, D, { products: D.products.concat([p]) }));
    }
    if (row.draft) {
      const dr = row.draft;
      if (field === 'date' && value.trim()) {
        const base = C.parseDateLoose(dr.date).iso || C.todayIso();
        const pd = C.parseDateLoose(value, base);
        if (!pd.ok) { setErr(row.key, G.active.c, pd.error); return false; }
        dr.date = C.formatDate(pd.iso);
      } else if (field === 'qty' && value.trim()) {
        const q = C.toInt(value);
        if (!(dr.type === 'open' ? q >= 0 : q > 0)) { setErr(row.key, G.active.c, 'จำนวนต้องเป็นจำนวนเต็ม' + (dr.type === 'open' ? 'ตั้งแต่ 0 ขึ้นไป' : 'มากกว่า 0')); return false; }
        dr.qty = String(q);
      } else dr[field] = field === 'code' ? C.normalizeCode(value) : value.trim();
      if (value !== cellRaw(row, COLS[G.active.c].k)) dr.touched = true;
      const res = C.rowToEntry(D, dr);
      if (res.ok) {
        commitData(C.upsertEntry(D, res.entry));
        G.pinned.push(res.entry.id);
        G.drafts = G.drafts.filter(d => d !== dr);
        if (G.active.key === row.key) G.active.key = 'e:' + res.entry.id;
        if (G.edit && G.edit.key === row.key) G.edit.key = 'e:' + res.entry.id;
      }
      return true;
    }
    const vm = { id: row.id, seq: row.seq, orderId: row.orderId, note: row.note, type: row.type, date: row.date, code: row.code, po: row.po, invoice: row.invoice, qty: row.qty };
    vm[field] = value;
    const res = C.rowToEntry(D, vm, { baseIso: row.iso });
    if (!res.ok) {
      const msg = res.errors[field] || Object.values(res.errors)[0];
      setErr(row.key, G.active.c, msg);
      return false;
    }
    const old = D.entries.find(e => e.id === row.id);
    const changed = ['date', 'productId', 'qty', 'po', 'invoice'].some(k => old[k] !== res.entry[k]);
    if (changed) commitData(C.upsertEntry(D, res.entry));
    return true;
  }

  /** Commit the open editor. dir: 'next' | 'prev' | 'up' | 'down' | null. Returns true on success. */
  async function commitEdit(dir) {
    if (!G.edit || busy) return !G.edit;
    busy = true;
    try {
      const input = $('#cellEditor');
      const value = input ? input.value : '';
      closeCombo();
      const row = gridRows[rowIndex(G.edit.key)];
      if (!row) { G.edit = null; return true; }
      const c = G.edit.c;
      const ok = await applyCell(row, fieldOf(COLS[c].k, row), value);
      if (!ok) { const i = $('#cellEditor'); if (i) i.focus(); return false; }
      const wasFresh = row.fresh;
      const type = row.type;
      G.edit = null;
      clearErr();
      computeRows();
      const cur = gridRows[rowIndex(G.active.key)];
      refreshGrid();
      afterMove(dir, cur, c, wasFresh, type);
      return true;
    } finally {
      busy = false;
    }
  }

  function afterMove(dir, row, c, wasFresh, type) {
    const sheet = $('#sheet');
    if (sheet) sheet.focus({ preventScroll: true });
    if (!dir || !row) return;
    const r = rowIndex(row.key);
    if (dir === 'down' || dir === 'up') { move(dir === 'down' ? 1 : -1, 0); return; }
    const ed = editableCols(row);
    if (dir === 'prev') {
      const pc = C.nextEditable(ed, c, -1);
      if (pc >= 0) select(row.key, pc);
      else if (r > 0) { const pr = gridRows[r - 1]; select(pr.key, C.nextEditable(editableCols(pr), COLS.length, -1)); }
      return;
    }
    const nc = C.nextEditable(ed, c, 1);
    if (nc >= 0) {
      select(row.key, nc);
      // a new row is filled left-to-right without extra Enter presses
      if (row.draft) startEdit();
      return;
    }
    if (r === gridRows.length - 1 && wasFresh) {
      // finished the last new row: start the next one of the same kind, copying date and code
      addDraft(type, { date: row.date, code: row.code });
      return;
    }
    if (r < gridRows.length - 1) select(gridRows[r + 1].key, 0);
  }

  function defaultDate() {
    const moves = D.entries.filter(e => e.type !== 'open');
    let iso = moves.length ? moves.reduce((a, b) => ((a.seq || 0) > (b.seq || 0) ? a : b)).date : C.todayIso();
    if (G.month && iso.slice(0, 7) !== G.month) iso = G.month + '-01';
    return C.formatDate(iso);
  }

  function addDraft(type, prefill) {
    const pf = prefill || {};
    const code = pf.code || (G.product ? (productById(G.product) || {}).code : '') || '';
    const d = { key: 'd:' + (G.nextDraft++), type, date: pf.date || (type === 'open' ? lastYearEnd() : defaultDate()), code, po: '', invoice: '', qty: '', touched: false };
    G.drafts.push(d);
    G.active = { key: d.key, c: 0 };
    clearErr();
    refreshGrid();
    startEdit();
  }

  async function deleteRow(key) {
    if (G.edit) cancelEdit();
    const row = gridRows[rowIndex(key)];
    if (!row) return;
    if (row.draft) { dropDraft(key); return; }
    const e = D.entries.find(x => x.id === row.id);
    const desc = C.formatDate(e.date) + ' · ' + row.code + ' · ' + (e.type === 'out' ? 'จ่าย ' : e.type === 'in' ? 'รับ ' : 'ยอดยกมา ') + C.fmtNum(e.qty) + ' ตัว' +
      (e.po ? ' · ' + e.po : '') + (e.invoice ? ' · ใบกำกับ ' + e.invoice : '');
    if (!(await confirmBox('ลบแถวนี้?', '<p><b>' + esc(desc) + '</b></p><p class="hint">ลบแล้วกด Ctrl+Z เพื่อเอากลับคืนได้</p>', 'ลบแถว', true))) return;
    const i = rowIndex(key);
    commitData(C.removeEntry(D, row.id));
    G.pinned = G.pinned.filter(id => id !== row.id);
    computeRows();
    const next = gridRows[Math.min(i, gridRows.length - 1)];
    G.active.key = next ? next.key : null;
    refreshGrid();
    toast('ลบแถวแล้ว · กด Ctrl+Z เพื่อย้อนกลับ');
    const s = $('#sheet'); if (s) s.focus({ preventScroll: true });
  }

  async function clearCell() {
    const row = activeRow();
    if (!row) return;
    const k = COLS[G.active.c].k;
    if (!canEdit(row, k)) return;
    if (k === 'doc' || row.draft) {
      await applyCell(row, fieldOf(k, row), '');
      refreshGrid();
    } else updateStatus('ช่องนี้ต้องมีข้อมูล กด Enter เพื่อแก้ไข');
  }

  /** Ask to create a product that does not exist yet. Returns the product or null. */
  async function askCreateProduct(code) {
    const r = await ask({
      title: 'เพิ่มเบอร์ใหม่?',
      html: '<p>ยังไม่มีเบอร์ <b>' + esc(code) + '</b> ในระบบ ต้องการเพิ่มเป็นเบอร์ใหม่หรือไม่?</p>' +
        '<label for="dlgCost">ราคาทุนต่อตัว (บาท) — แก้ภายหลังได้ในหน้า "เบอร์โช้คอัพ"</label><input id="dlgCost" name="cost" class="num" inputmode="decimal" value="">',
      buttons: [{ label: 'ยกเลิก', value: 'cancel' }, { label: 'เพิ่มเบอร์ ' + code, value: 'ok', cls: 'primary' }]
    });
    if (r.action !== 'ok') return null;
    const v = C.validateProduct(D, code, r.fields.cost);
    if (v.errors.length) { toast(v.errors.join(' / '), 'err'); return null; }
    return { id: C.uid(), code: v.code, cost: v.cost };
  }

  /* ---- product combobox ---- */
  let combo = { items: [], idx: -1, input: null };
  function openCombo(input) {
    combo.input = input;
    updateCombo();
  }
  function updateCombo() {
    const input = combo.input;
    const box = $('#combo');
    if (!input || !document.body.contains(input)) { closeCombo(); return; }
    const text = input.value;
    const list = C.searchProducts(D, text, 8);
    const exact = list.some(p => p.code === C.normalizeCode(text));
    combo.items = list.map(p => ({ code: p.code, bal: C.balanceAsOf(D.entries, p.id) }));
    if (text.trim() && !exact) combo.items.push({ code: C.normalizeCode(text), isNew: true });
    combo.idx = text.trim() && combo.items.length ? 0 : -1;
    if (!combo.items.length) { box.hidden = true; return; }
    box.innerHTML = combo.items.map((it, i) => '<button type="button" class="opt' + (it.isNew ? ' new' : '') + '" role="option" data-i="' + i + '" aria-selected="' + (i === combo.idx) + '">' +
      (it.isNew ? '+ เพิ่มเบอร์ใหม่ "' + esc(it.code) + '"' : esc(it.code) + '<small>คงเหลือ ' + C.fmtNum(it.bal) + '</small>') + '</button>').join('');
    const r = input.getBoundingClientRect();
    box.style.left = r.left + 'px';
    box.style.minWidth = Math.max(260, r.width) + 'px';
    const below = window.innerHeight - r.bottom;
    if (below < 240) { box.style.top = ''; box.style.bottom = (window.innerHeight - r.top + 4) + 'px'; }
    else { box.style.bottom = ''; box.style.top = (r.bottom + 4) + 'px'; }
    box.hidden = false;
  }
  function comboMove(d) {
    if ($('#combo').hidden || !combo.items.length) return false;
    combo.idx = (combo.idx + d + combo.items.length) % combo.items.length;
    $$('#combo .opt').forEach((b, i) => b.setAttribute('aria-selected', String(i === combo.idx)));
    const sel = $('#combo .opt[aria-selected="true"]'); if (sel) sel.scrollIntoView({ block: 'nearest' });
    return true;
  }
  function comboPick(i) {
    const it = combo.items[i];
    if (it && combo.input) combo.input.value = it.code;
  }
  function closeCombo() {
    const box = $('#combo');
    if (box) box.hidden = true;
    combo = { items: [], idx: -1, input: null };
  }

  /* ---- keyboard on the grid ---- */
  async function onGridKey(e) {
    if (G.edit) {
      const k = COLS[G.edit.c].k;
      const comboOpen = !$('#combo').hidden;
      if (e.key === 'Enter') {
        e.preventDefault();
        if (comboOpen && combo.idx >= 0) comboPick(combo.idx);
        await commitEdit('next');
      } else if (e.key === 'Tab') {
        e.preventDefault();
        if (comboOpen && combo.idx >= 0) comboPick(combo.idx);
        await commitEdit(e.shiftKey ? 'prev' : 'next');
      } else if (e.key === 'Escape') {
        e.preventDefault();
        if (comboOpen && k === 'code') closeCombo(); else cancelEdit();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (k === 'code' && comboMove(e.key === 'ArrowDown' ? 1 : -1)) return;
        await commitEdit(e.key === 'ArrowDown' ? 'down' : 'up');
      }
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); move(ctrl ? 1e6 : 1, 0); return;
      case 'ArrowUp': e.preventDefault(); move(ctrl ? -1e6 : -1, 0); return;
      case 'ArrowLeft': e.preventDefault(); move(0, -1); return;
      case 'ArrowRight': e.preventDefault(); move(0, 1); return;
      case 'PageDown': e.preventDefault(); move(10, 0); return;
      case 'PageUp': e.preventDefault(); move(-10, 0); return;
      case 'Home': e.preventDefault(); if (ctrl) move(-1e6, 0); else select(G.active.key, 0); return;
      case 'End': e.preventDefault(); if (ctrl) move(1e6, 0); else select(G.active.key, COLS.length - 1); return;
      case 'Tab': {
        e.preventDefault();
        const row = activeRow(); if (!row) return;
        const nc = C.nextEditable(editableCols(row), G.active.c, e.shiftKey ? -1 : 1);
        if (nc >= 0) select(row.key, nc); else move(e.shiftKey ? -1 : 1, 0);
        return;
      }
      case 'Enter': case 'F2': e.preventDefault(); startEdit(null, e.key === 'F2'); return;
      case 'Escape': {
        const row = activeRow();
        if (row && row.draft && !row.draft.touched) dropDraft(row.key);
        return;
      }
      case 'Delete': case 'Backspace':
        e.preventDefault();
        if (ctrl) { const row = activeRow(); if (row) deleteRow(row.key); } else clearCell();
        return;
    }
    if (e.key.length === 1 && !ctrl && !e.altKey) {
      e.preventDefault();
      startEdit(e.key);
    }
  }

  /* =====================================================================
   * PRODUCTS
   * ===================================================================== */
  function renderProducts() {
    const list = C.sortedProducts(D);
    const ed = UI.products.editing;
    let h = '<div class="page-head"><h1>เบอร์โช้คอัพ</h1><span class="sub">รายการสินค้าและราคาทุนต่อตัว · เพิ่มเบอร์ใหม่พร้อมยอดยกมาได้ในแถวเดียว</span></div>';
    h += '<div class="toolbar"><button class="btn primary" data-act="prod-add">' + ICON.plus + ' เพิ่มเบอร์ใหม่</button>' +
      '<button class="btn" data-act="prod-bulk">เพิ่มหลายเบอร์ (วางจาก Excel)</button><span class="spacer"></span>' +
      '<span class="hint">ทั้งหมด ' + list.length + ' เบอร์</span></div>';
    h += '<div class="table-wrap"><table class="grid" id="prodTable"><thead><tr><th class="rowno c">#</th><th>เบอร์โช้คอัพ</th><th class="n">ราคาทุน/ตัว (บาท)</th>' +
      '<th class="n">คงเหลือปัจจุบัน</th><th class="n">มูลค่า (บาท)</th><th class="n">จำนวนรายการ</th><th class="actions"></th></tr></thead><tbody>';
    list.forEach((p, i) => {
      if (ed && ed.id === p.id) { h += prodEditRow(ed.draft, i + 1, false); return; }
      const q = C.balanceAsOf(D.entries, p.id);
      const n = D.entries.filter(e => e.productId === p.id).length;
      h += '<tr><td class="rowno c">' + (i + 1) + '</td><td><b>' + esc(p.code) + '</b></td><td class="n">' + C.fmtMoney(p.cost) +
        (p.cost ? '' : ' <span class="tag warn">ยังไม่ใส่ราคา</span>') + '</td>' +
        '<td class="n' + (q < 0 ? ' neg' : '') + '">' + C.fmtNum(q) + '</td><td class="n">' + C.fmtMoney(q * p.cost) + '</td><td class="n">' + n + '</td>' +
        '<td class="actions"><button class="btn sm" data-act="prod-ledger" data-id="' + esc(p.id) + '">ดูสมุดสต็อก</button> ' +
        '<button class="btn sm" data-act="prod-edit" data-id="' + esc(p.id) + '">แก้ไข</button> ' +
        '<button class="btn sm danger" data-act="prod-del" data-id="' + esc(p.id) + '">ลบ</button></td></tr>';
    });
    if (ed && ed.id === 'new') h += prodEditRow(ed.draft, list.length + 1, true);
    if (!list.length && !ed) h += '<tr><td colspan="7" class="empty">ยังไม่มีเบอร์โช้คอัพ — กด "เพิ่มเบอร์ใหม่"</td></tr>';
    h += '</tbody></table></div>';
    return h;
  }

  function prodEditRow(d, no, isNew) {
    let h = '<tr class="editing"><td class="rowno c">' + no + '</td>' +
      '<td><input name="code" value="' + esc(d.code) + '" placeholder="เช่น S 9879" aria-label="เบอร์โช้คอัพ" data-autofocus></td>' +
      '<td><input name="cost" class="num" value="' + esc(d.cost) + '" inputmode="decimal" aria-label="ราคาทุนต่อตัว" placeholder="250"></td>';
    if (isNew) {
      h += '<td colspan="2"><div class="field"><span>ยอดยกมา</span><input name="open" class="num" value="' + esc(d.open) + '" inputmode="numeric" size="5" aria-label="ยอดยกมา (ตัว)" placeholder="0">' +
        '<span>ณ วันที่</span><input name="odate" value="' + esc(d.odate) + '" size="8" aria-label="วันที่ยอดยกมา"></div></td><td></td>';
    } else {
      h += '<td colspan="3" class="hint">เปลี่ยนเบอร์หรือราคาทุนได้ ยอดคงเหลือไม่เปลี่ยน</td>';
    }
    h += '<td class="actions"><button class="btn sm recv" data-act="prod-save">✓ บันทึก</button> <button class="btn sm" data-act="prod-cancel">ยกเลิก</button></td></tr>';
    const m = UI.products.msgs;
    if (m && m.length) h += '<tr class="row-msg"><td></td><td colspan="6" role="alert">' + m.map(esc).join('<br>') + '</td></tr>';
    return h;
  }

  function readProdDraft() {
    const tr = $('#prodTable tr.editing');
    const ed = UI.products.editing;
    if (!tr || !ed) return ed && ed.draft;
    $$('input', tr).forEach(i => { ed.draft[i.name] = i.value; });
    return ed.draft;
  }

  function prodSave() {
    const ed = UI.products.editing;
    const d = readProdDraft();
    const isNew = ed.id === 'new';
    const v = C.validateProduct(D, d.code, d.cost, isNew ? null : ed.id);
    const errors = v.errors.slice();
    let openQty = 0, openIso = '';
    if (isNew && String(d.open || '').trim() !== '') {
      openQty = C.toInt(d.open);
      if (!(openQty >= 0)) errors.push('ยอดยกมาต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป');
      const pd = C.parseDate(d.odate);
      if (!pd.ok) errors.push('วันที่ยอดยกมา: ' + pd.error); else openIso = pd.iso;
    }
    if (errors.length) { UI.products.msgs = errors; render(); return; }
    const next = Object.assign({}, D);
    if (isNew) {
      const p = { id: C.uid(), code: v.code, cost: v.cost };
      next.products = D.products.concat([p]);
      if (openIso) {
        next.entries = D.entries.concat([{ id: C.uid(), seq: D.nextSeq, date: openIso, productId: p.id, type: 'open', qty: openQty, po: '', invoice: '', note: '', orderId: '' }]);
        next.nextSeq = D.nextSeq + 1;
      }
      commitData(next);
      toast('เพิ่มเบอร์ ' + p.code + ' แล้ว', 'ok');
      UI.products.editing = { id: 'new', draft: { code: '', cost: d.cost, open: '', odate: d.odate } }; // continuous entry
    } else {
      const oldCode = productById(ed.id).code;
      next.products = D.products.map(p => (p.id === ed.id ? Object.assign({}, p, { code: v.code, cost: v.cost }) : p));
      if (oldCode !== v.code) { // keep production orders pointing at the renamed code
        next.orders = D.orders.map(o => Object.assign({}, o, { lines: o.lines.map(l => (l.code === oldCode ? { code: v.code, qty: l.qty } : l)) }));
        UI.orders.draft = null;
      }
      commitData(next);
      toast('บันทึกแล้ว', 'ok');
      UI.products.editing = null;
    }
    UI.products.msgs = null;
    render();
    const tr = $('#prodTable tr.editing');
    if (tr) tr.scrollIntoView({ block: 'center' });
  }

  async function prodDelete(id) {
    const p = productById(id);
    if (!p) return;
    const n = D.entries.filter(e => e.productId === id).length;
    const ok = await confirmBox('ลบเบอร์ ' + p.code + '?',
      n ? '<p class="banner err">เบอร์นี้มี <b>' + n + ' รายการ</b> ในสมุดสต็อก ถ้าลบ รายการทั้งหมดของเบอร์นี้จะถูกลบด้วย</p>' : '<p>ยังไม่มีรายการในสมุดสต็อก</p>',
      n ? 'ลบเบอร์และ ' + n + ' รายการ' : 'ลบเบอร์', true);
    if (!ok) return;
    if (n) await api.safetyCopy('before-delete-' + p.code);
    commitData(Object.assign({}, D, { products: D.products.filter(x => x.id !== id), entries: D.entries.filter(e => e.productId !== id) }));
    if (UI.lg.product === id) UI.lg.product = '';
    toast('ลบเบอร์ ' + p.code + ' แล้ว');
    render();
  }

  async function prodBulk() {
    const r = await ask({
      title: 'เพิ่มหลายเบอร์พร้อมกัน',
      html: '<p class="hint">วางข้อมูลจาก Excel หรือพิมพ์บรรทัดละ 1 เบอร์: <b>เบอร์ [Tab หรือ ,] ราคาทุน [Tab หรือ ,] ยอดยกมา</b><br>เช่น <code>S 9879, 250, 15</code> (ราคาทุนและยอดยกมาเว้นได้)</p>' +
        '<textarea name="text" aria-label="รายการเบอร์"></textarea>' +
        '<label for="bulkDate">ยอดยกมา ณ วันที่</label><input id="bulkDate" name="odate" value="' + esc(lastYearEnd()) + '">',
      buttons: [{ label: 'ยกเลิก', value: 'cancel' }, { label: 'ตรวจสอบและเพิ่ม', value: 'ok', cls: 'primary' }]
    });
    if (r.action !== 'ok') return;
    const pd = C.parseDate(r.fields.odate);
    if (!pd.ok) { toast('วันที่ยอดยกมา: ' + pd.error, 'err'); return; }
    const errors = [];
    const items = [];
    const tmp = Object.assign({}, D, { products: D.products.slice() });
    r.fields.text.split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      const parts = line.includes('\t') ? line.split('\t') : line.split(',');
      const [code, cost, open] = parts.map(s => (s || '').trim());
      const v = C.validateProduct(tmp, code, cost);
      const q = open ? C.toInt(open) : 0;
      if (v.errors.length) errors.push('บรรทัด ' + (i + 1) + ': ' + v.errors.join(', '));
      else if (!(q >= 0)) errors.push('บรรทัด ' + (i + 1) + ': ยอดยกมาไม่ถูกต้อง');
      else {
        const p = { id: C.uid(), code: v.code, cost: v.cost };
        tmp.products.push(p);
        items.push({ p, q, hasOpen: !!open });
      }
    });
    if (!items.length && !errors.length) return;
    const ok = await confirmBox('ยืนยันเพิ่ม ' + items.length + ' เบอร์',
      (errors.length ? '<div class="banner err">ข้ามบรรทัดที่ผิด:' + listHtml(errors) + '</div>' : '') +
      '<p>จะเพิ่ม: ' + items.map(x => esc(x.p.code) + (x.hasOpen ? ' (ยกมา ' + x.q + ')' : '')).join(', ') + '</p>', 'เพิ่ม ' + items.length + ' เบอร์');
    if (!ok || !items.length) return;
    let seq = D.nextSeq;
    const entries = items.filter(x => x.hasOpen).map(x => ({ id: C.uid() + seq, seq: seq++, date: pd.iso, productId: x.p.id, type: 'open', qty: x.q, po: '', invoice: '', note: '', orderId: '' }));
    commitData(Object.assign({}, D, { products: tmp.products, entries: D.entries.concat(entries), nextSeq: seq }));
    toast('เพิ่ม ' + items.length + ' เบอร์แล้ว', 'ok');
    render();
  }

  /* =====================================================================
   * PRODUCTION ORDERS
   * ===================================================================== */
  function orderToDraft(o) {
    return {
      id: o.id, no: o.no, date: C.formatDate(o.date), orderedBy: o.orderedBy, postedAt: o.postedAt,
      lines: o.lines.map(l => ({ code: l.code, qty: l.qty ? String(l.qty) : '' })), isNew: !D.orders.some(x => x.id === o.id)
    };
  }

  function sortedOrders() {
    return D.orders.slice().sort((a, b) => (a.date === b.date ? (C.orderNumberValue(b.no) || 0) - (C.orderNumberValue(a.no) || 0) : a.date < b.date ? 1 : -1));
  }

  function renderOrders() {
    const o = UI.orders;
    if (!o.draft) {
      const first = o.currentId && D.orders.find(x => x.id === o.currentId);
      o.draft = orderToDraft(first || C.emptyOrder(D));
      o.currentId = o.draft.id;
      o.dirty = false;
    }
    const d = o.draft;
    let h = '<div class="page-head"><h1>ใบสั่งผลิต</h1><span class="sub">เก็บไว้ในโปรแกรม พิมพ์ได้ เปิดใน Excel ได้ · กด "รับเข้าสต็อก" เพื่อลงยอดรับในสมุดสต็อกด้วยเลข SH เดียวกัน</span></div>';
    h += '<div class="orders"><div class="order-list noprint" role="list"><div class="new-wrap"><button class="btn primary" data-act="order-new" style="width:100%">' + ICON.plus + ' ใบสั่งผลิตใหม่</button></div>';
    if (d.isNew) h += '<button class="item" aria-current="true" role="listitem"><div class="no">' + esc(d.no || 'ใบใหม่') + ' <span class="tag warn">ยังไม่บันทึก</span></div><div class="meta">' + esc(d.date) + '</div></button>';
    for (const x of sortedOrders()) {
      h += '<button class="item" role="listitem" data-act="order-open" data-id="' + esc(x.id) + '"' + (x.id === d.id ? ' aria-current="true"' : '') + '><div class="no">' + esc(x.no) + ' ' +
        (x.postedAt ? '<span class="tag recv">รับเข้าสต็อกแล้ว</span>' : '<span class="tag">ยังไม่รับเข้า</span>') + '</div>' +
        '<div class="meta">' + C.formatDate(x.date) + ' · ' + x.lines.filter(l => l.code).length + ' รายการ · ' + C.fmtNum(C.orderTotal(x)) + ' ตัว</div></button>';
    }
    if (!D.orders.length && !d.isNew) h += '<div class="empty">ยังไม่มีใบสั่งผลิต</div>';
    h += '</div><div>';
    h += '<div class="order-tools noprint">' +
      '<button class="btn primary" data-act="order-save">บันทึก</button>' +
      '<button class="btn" data-act="order-print">' + ICON.print + ' พิมพ์</button>' +
      '<button class="btn" data-act="order-excel">' + ICON.excel + ' เปิดใน Excel</button>' +
      '<button class="btn recv" data-act="order-post">รับเข้าสต็อก</button>' +
      '<span class="spacer" style="flex:1"></span>' +
      (d.isNew ? '' : '<button class="btn danger" data-act="order-del">ลบใบนี้</button>') +
      '<span id="orderDirty" class="hint">' + (o.dirty ? '● ยังไม่บันทึก' : '') + '</span></div>';
    if (d.postedAt) h += '<div class="banner info noprint">รับเข้าสต็อกแล้วเมื่อ ' + C.formatDate(d.postedAt) + ' — ถ้าแก้ไขจำนวน ให้กด "รับเข้าสต็อก" อีกครั้งเพื่ออัปเดตสมุดสต็อก</div>';
    if (o.msgs && o.msgs.length) h += '<div class="banner err noprint" role="alert">' + o.msgs.map(esc).join('<br>') + '</div>';
    h += '<div class="paper" id="orderPaper"><div class="title">ใบสั่งผลิตโช้คอัพ</div>' +
      '<div class="line"><label for="oDate">วันที่</label><input class="dot-in" id="oDate" data-o="date" value="' + esc(d.date) + '" placeholder="19-5-69">' +
      '<label for="oNo">เลขที่ใบสั่งผลิต</label><input class="dot-in" id="oNo" data-o="no" value="' + esc(d.no) + '"></div>' +
      '<div class="line"><label for="oBy">ผู้สั่งผลิต</label><input class="dot-in" id="oBy" data-o="orderedBy" value="' + esc(d.orderedBy) + '"></div>' +
      '<table><thead><tr><th style="width:50%">เบอร์โช้คอัพ</th><th>จำนวน/ตัว</th></tr></thead><tbody>';
    d.lines.forEach((l, i) => {
      h += '<tr><td class="code"><span class="rn">' + (i + 1) + '</span><input data-line="' + i + '" data-f="code" list="productCodes" autocomplete="off" value="' + esc(l.code) + '" aria-label="เบอร์โช้คอัพ แถว ' + (i + 1) + '"></td>' +
        '<td class="qty"><input data-line="' + i + '" data-f="qty" inputmode="numeric" value="' + esc(l.qty) + '" aria-label="จำนวน แถว ' + (i + 1) + '"></td></tr>';
    });
    h += '</tbody></table></div></div></div>';
    return h;
  }

  function markOrderDirty() {
    UI.orders.dirty = true;
    const el = $('#orderDirty');
    if (el) el.textContent = '● ยังไม่บันทึก';
  }

  /** Validate + store current draft. Returns true on success. */
  async function saveOrder(silent) {
    const o = UI.orders;
    const res = C.validateOrder(D, o.draft);
    if (res.errors.length) { o.msgs = res.errors; UI.tab === 'orders' && render(); return false; }
    if (res.warnings.length && !silent) {
      const ok = await confirmBox('ตรวจสอบก่อนบันทึก', listHtml(res.warnings), 'บันทึกต่อ');
      if (!ok) return false;
    }
    const exists = D.orders.some(x => x.id === res.order.id);
    commitData(Object.assign({}, D, { orders: exists ? D.orders.map(x => (x.id === res.order.id ? res.order : x)) : D.orders.concat([res.order]) }));
    o.draft = orderToDraft(res.order);
    o.currentId = res.order.id;
    o.dirty = false;
    o.msgs = null;
    if (!silent) toast('บันทึกใบสั่งผลิต ' + res.order.no + ' แล้ว', 'ok');
    if (UI.tab === 'orders') render();
    return true;
  }

  async function orderOpen(id) {
    if (UI.orders.dirty && !(await leaveGuard())) return;
    const x = D.orders.find(o => o.id === id);
    if (!x) return;
    UI.orders.draft = orderToDraft(x);
    UI.orders.currentId = id;
    UI.orders.dirty = false;
    UI.orders.msgs = null;
    render();
  }

  async function orderNew() {
    if (UI.orders.dirty && !(await leaveGuard())) return;
    UI.orders.draft = orderToDraft(C.emptyOrder(D));
    UI.orders.currentId = UI.orders.draft.id;
    UI.orders.dirty = false;
    UI.orders.msgs = null;
    render();
    const el = $('#oDate'); if (el) el.focus();
  }

  async function orderPrint() {
    if ((UI.orders.dirty || UI.orders.draft.isNew) && !(await saveOrder(true))) return;
    doPrint('ใบสั่งผลิต ' + UI.orders.draft.no);
  }

  async function orderExcel() {
    if ((UI.orders.dirty || UI.orders.draft.isNew) && !(await saveOrder(true))) return;
    const order = D.orders.find(x => x.id === UI.orders.currentId);
    toast('กำลังเปิด Excel…');
    const r = await api.excelOrder(order);
    if (!r.ok) toast(r.error || 'เปิด Excel ไม่ได้', 'err');
  }

  async function orderPost() {
    if ((UI.orders.dirty || UI.orders.draft.isNew) && !(await saveOrder(true))) return;
    let order = D.orders.find(x => x.id === UI.orders.currentId);
    const lines = order.lines.filter(l => l.code && l.qty);
    const unknown = lines.filter(l => !C.findProductByCode(D, l.code)).map(l => l.code);
    const r = await ask({
      title: 'รับเข้าสต็อก ' + order.no,
      html: (order.postedAt ? '<div class="banner warn">ใบนี้รับเข้าสต็อกไปแล้วเมื่อ ' + C.formatDate(order.postedAt) + ' — ทำซ้ำจะ<b>แทนที่</b>รายการรับเข้าเดิมของใบนี้ (ไม่บวกซ้ำ)</div>' : '') +
        '<p>จะบันทึก "รับ" ลงสมุดสต็อก ' + lines.length + ' รายการ รวม ' + C.fmtNum(C.orderTotal(order)) + ' ตัว เลขที่ใบสั่งผลิต <b>' + esc(order.no) + '</b></p>' +
        listHtml(lines.map(l => l.code + ' — ' + C.fmtNum(l.qty) + ' ตัว')) +
        (unknown.length ? '<div class="banner warn">เบอร์ที่ยังไม่มีในระบบจะถูกเพิ่มให้อัตโนมัติ (ราคาทุน 0 — ไปใส่ราคาทุนในหน้า "เบอร์โช้คอัพ"): <b>' + unknown.map(esc).join(', ') + '</b></div>' : '') +
        '<label for="postDate">วันที่รับเข้า</label><input id="postDate" name="date" value="' + esc(C.formatDate(order.postedAt || order.date)) + '">',
      buttons: [{ label: 'ยกเลิก', value: 'cancel' }, { label: 'ยืนยันรับเข้าสต็อก', value: 'ok', cls: 'primary' }]
    });
    if (r.action !== 'ok') return;
    const pd = C.parseDate(r.fields.date);
    if (!pd.ok) { toast('วันที่รับเข้า: ' + pd.error, 'err'); return; }
    let data = D;
    if (unknown.length) data = Object.assign({}, D, { products: D.products.concat(unknown.map(code => ({ id: C.uid(), code, cost: 0 }))) });
    try {
      data = C.postOrderToLedger(data, order, pd.iso);
    } catch (err) { toast(err.message, 'err'); return; }
    commitData(data);
    order = D.orders.find(x => x.id === order.id);
    UI.orders.draft = orderToDraft(order);
    toast('รับเข้าสต็อกแล้ว ' + lines.length + ' รายการ', 'ok');
    const negs = C.findNegatives(D.entries);
    if (negs.length) toast('ยังมีเบอร์ที่ยอดคงเหลือติดลบ ดูในหน้าสมุดสต็อก', 'err');
    render();
  }

  async function orderDelete() {
    const order = D.orders.find(x => x.id === UI.orders.currentId);
    if (!order) return;
    const linked = D.entries.filter(e => e.orderId === order.id).length;
    const buttons = [{ label: 'ยกเลิก', value: 'cancel' }];
    if (linked) {
      buttons.push({ label: 'ลบเฉพาะใบสั่งผลิต', value: 'only', cls: 'danger' });
      buttons.push({ label: 'ลบใบสั่งผลิตและรายการรับเข้า ' + linked + ' รายการ', value: 'all', cls: 'danger' });
    } else buttons.push({ label: 'ลบใบสั่งผลิต', value: 'only', cls: 'danger' });
    const r = await ask({ title: 'ลบใบสั่งผลิต ' + order.no + '?', html: linked ? '<p>ใบนี้มีรายการรับเข้าในสมุดสต็อก ' + linked + ' รายการ</p>' : '<p>ต้องการลบใบสั่งผลิตนี้หรือไม่?</p>', buttons });
    if (r.action !== 'only' && r.action !== 'all') return;
    const entries = r.action === 'all' ? D.entries.filter(e => e.orderId !== order.id) : D.entries.map(e => (e.orderId === order.id ? Object.assign({}, e, { orderId: '' }) : e));
    commitData(Object.assign({}, D, { orders: D.orders.filter(x => x.id !== order.id), entries }));
    UI.orders.draft = null; UI.orders.currentId = null; UI.orders.dirty = false;
    toast('ลบใบสั่งผลิต ' + order.no + ' แล้ว');
    render();
  }

  /* =====================================================================
   * SUMMARY (combined page for all products)
   * ===================================================================== */
  function groupLabel(g) {
    return g ? 'กลุ่ม ' + g : 'รุ่นรถ / อื่น ๆ';
  }

  function renderSummary() {
    const s = UI.summary;
    const asOf = s.mode === 'year' ? C.yearEndIso(s.year) : C.todayIso();
    const sum = C.stockSummary(D, asOf);
    const years = C.yearsInData(D);
    const groups = C.groupSummary(sum);
    let h = '<div class="page-head"><h1>สรุปรายปี</h1><span class="sub">ทุกเบอร์ เรียงตามกลุ่ม (S, SR, SRG…) แล้วตามเลข พร้อมรวมยอด</span></div>';
    h += '<div class="toolbar"><label class="field"><span>แสดง</span><select data-sum="mode"><option value="year"' + (s.mode === 'year' ? ' selected' : '') + '>คงเหลือ ณ 31 ธันวาคม ของปี</option>' +
      '<option value="today"' + (s.mode === 'today' ? ' selected' : '') + '>คงเหลือ ณ วันนี้</option></select></label>';
    if (s.mode === 'year') h += '<label class="field"><span>ปี พ.ศ.</span><select data-sum="year">' + years.map(y => '<option' + (y === s.year ? ' selected' : '') + '>' + y + '</option>').join('') + '</select></label>';
    h += '<label class="field"><input type="checkbox" data-sum="hideZero"' + (s.hideZero ? ' checked' : '') + '> <span>ซ่อนเบอร์ที่เหลือ 0</span></label>';
    h += '<span class="spacer"></span><button class="btn" data-act="excel-ledger">' + ICON.excel + ' เปิดใน Excel</button><button class="btn primary" data-act="print">' + ICON.print + ' พิมพ์หน้านี้</button></div>';
    const title = 'สต็อกสินค้า' + D.company.name + ' ณ วันที่ ' + C.formatDateLong(asOf);
    h += '<div class="print-only print-head"><h1>' + esc(title) + '</h1><div>เลขประจำตัวผู้เสียภาษีอากร ' + esc(D.company.taxId) + '</div></div>';
    h += '<div class="kpis noprint"><div class="kpi"><div class="label">คงเหลือรวม ณ ' + esc(C.formatDate(asOf)) + '</div><div class="value">' + C.fmtNum(sum.totalQty) + ' ตัว</div></div>' +
      '<div class="kpi"><div class="label">มูลค่ารวม</div><div class="value">' + C.fmtMoney(sum.totalValue) + ' บาท</div></div>' +
      '<div class="kpi"><div class="label">จำนวนเบอร์</div><div class="value">' + sum.rows.length + '</div></div></div>';
    h += '<div class="table-wrap"><table class="grid summary"><colgroup><col style="width:72px"><col><col style="width:18%"><col style="width:18%"><col style="width:20%"></colgroup>' +
      '<thead><tr><th class="c">ลำดับ</th><th>รหัสสินค้า</th><th class="n">จำนวนคงเหลือ</th><th class="n">ราคาทุน/ตัว</th><th class="n">มูลค่า (บาท)</th></tr></thead><tbody>';
    let no = 0;
    for (const g of groups) {
      const rows = s.hideZero ? g.rows.filter(r => r.qty !== 0) : g.rows;
      if (!rows.length) continue;
      h += '<tr class="grp-head"><td colspan="5">' + esc(groupLabel(g.group)) + ' <span class="hint">(' + g.rows.length + ' เบอร์)</span></td></tr>';
      for (const r of rows) {
        h += '<tr><td class="c">' + (++no) + '</td><td>' + esc(r.code) + '</td><td class="n' + (r.qty < 0 ? ' neg' : '') + '">' + C.fmtNum(r.qty) +
          '</td><td class="n">' + C.fmtNum(r.cost) + '</td><td class="n">' + C.fmtMoney(r.value) + '</td></tr>';
      }
      if (groups.length > 1) h += '<tr class="grp-total"><td></td><td>รวม' + esc(groupLabel(g.group)) + '</td><td class="n">' + C.fmtNum(g.totalQty) + '</td><td></td><td class="n">' + C.fmtMoney(g.totalValue) + '</td></tr>';
    }
    if (!sum.rows.length) h += '<tr><td colspan="5" class="empty">ไม่มีข้อมูล</td></tr>';
    h += '</tbody><tfoot><tr><td></td><td>รวมทั้งหมด</td><td class="n">' + C.fmtNum(sum.totalQty) + '</td><td></td><td class="n">' + C.fmtMoney(sum.totalValue) + '</td></tr></tfoot></table></div>';
    return h;
  }


  /* =====================================================================
   * SETTINGS
   * ===================================================================== */
  function renderSettings() {
    let h = '<div class="page-head"><h1>ตั้งค่า</h1><span class="sub">ข้อมูลทั้งหมดเก็บในเครื่องนี้เป็นไฟล์เดียว และสำรองอัตโนมัติทุกวัน</span></div>';
    h += '<div class="card"><h2>ข้อมูลบริษัท (แสดงบนรายงานและใบสั่งผลิต)</h2><div class="form-grid">' +
      '<label for="sCo">ชื่อสถานประกอบการ</label><input id="sCo" data-set="name" value="' + esc(D.company.name) + '">' +
      '<label for="sTax">เลขประจำตัวผู้เสียภาษี</label><input id="sTax" data-set="taxId" value="' + esc(D.company.taxId) + '" inputmode="numeric" maxlength="13">' +
      '<label for="sLow">เตือนเมื่อคงเหลือไม่เกิน (ตัว)</label><div><input id="sLow" data-set="lowStockLevel" class="num" value="' + esc(D.settings.lowStockLevel) + '" inputmode="numeric" style="max-width:140px"> <span class="hint">ใช้แสดงรายการ "ใกล้หมด" ในหน้าแรก</span></div>' +
      '<label for="sSh">เลขที่ใบสั่งผลิตล่าสุดบนกระดาษ</label><div><input id="sSh" data-set="lastOrderBaseline" class="num" value="' + esc(D.settings.lastOrderBaseline) + '" inputmode="numeric" style="max-width:140px"> ' +
      '<span class="hint">เช่น 29 = SH029 ใบถัดไปจะเป็น ' + esc(C.nextOrderNo(D)) + '</span></div>' +
      '</div><div class="toolbar" style="margin-top:12px"><button class="btn primary" data-act="settings-save">บันทึกการตั้งค่า</button></div></div>';
    h += '<div class="card"><h2>ที่เก็บข้อมูล</h2><p>ไฟล์ข้อมูล: <code class="path" id="infoFile">…</code></p>' +
      '<p class="hint">สำรองอัตโนมัติรายวันที่: <code class="path" id="infoBackup">…</code> (เก็บ 60 วันล่าสุด)</p>' +
      '<div class="toolbar"><button class="btn" data-act="open-folder">เปิดโฟลเดอร์ข้อมูล</button><button class="btn" data-act="change-folder">เปลี่ยนโฟลเดอร์เก็บข้อมูล…</button></div></div>';
    h += '<div class="card"><h2>สำรอง / กู้คืนข้อมูล</h2><p class="hint">แนะนำให้กด "สำรองข้อมูล" เก็บไว้ในแฟลชไดรฟ์หรือ Google Drive เป็นประจำ (เช่น ทุกสิ้นเดือน)</p>' +
      '<div class="toolbar"><button class="btn recv" data-act="backup">สำรองข้อมูลเป็นไฟล์…</button><button class="btn danger" data-act="restore">กู้คืนจากไฟล์สำรอง…</button></div></div>';
    h += '<p class="hint">โปรแกรม stock รุ่น <span id="infoVer"></span> · ขยายตัวอักษร: Ctrl และ + · ย่อ: Ctrl และ - · ปกติ: Ctrl และ 0</p>';
    return h;
  }

  async function fillSettingsInfo() {
    const i = await api.info();
    if ($('#infoFile')) $('#infoFile').textContent = i.dataFile;
    if ($('#infoBackup')) $('#infoBackup').textContent = i.backupDir;
    if ($('#infoVer')) $('#infoVer').textContent = i.version;
  }

  function settingsSave() {
    const g = k => ($('[data-set="' + k + '"]') || {}).value || '';
    const low = C.toInt(g('lowStockLevel'));
    const base = C.toInt(g('lastOrderBaseline'));
    const tax = g('taxId').trim();
    const errs = [];
    if (!g('name').trim()) errs.push('กรุณาใส่ชื่อสถานประกอบการ');
    if (tax && !/^\d{13}$/.test(tax)) errs.push('เลขประจำตัวผู้เสียภาษีต้องเป็นตัวเลข 13 หลัก');
    if (!(low >= 0)) errs.push('ค่าเตือนใกล้หมดต้องเป็นจำนวนเต็มตั้งแต่ 0 ขึ้นไป');
    if (!(base >= 0)) errs.push('เลขที่ใบสั่งผลิตล่าสุดต้องเป็นตัวเลข');
    if (errs.length) { toast(errs.join(' / '), 'err'); return; }
    commitData(Object.assign({}, D, { company: { name: g('name').trim(), taxId: tax }, settings: Object.assign({}, D.settings, { lowStockLevel: low, lastOrderBaseline: base }) }));
    toast('บันทึกการตั้งค่าแล้ว', 'ok');
    render();
  }

  async function changeFolder() {
    await saveChain;
    const r = await api.changeFolder(JSON.stringify(D, null, 1));
    if (r.canceled) return;
    if (!r.ok) { toast(r.error || 'เปลี่ยนโฟลเดอร์ไม่สำเร็จ', 'err'); return; }
    if (r.text) {
      D = C.migrate(JSON.parse(r.text));
      UI.orders.draft = null;
      refreshDatalist();
      toast('เปลี่ยนไปใช้ข้อมูลในโฟลเดอร์ใหม่แล้ว', 'ok');
    } else toast('ย้ายที่เก็บข้อมูลแล้ว', 'ok');
    render();
  }

  async function backup() {
    await saveChain;
    const r = await api.backup(JSON.stringify(D, null, 1));
    if (r.ok) toast('สำรองข้อมูลแล้ว: ' + r.path, 'ok');
    else if (!r.canceled) toast('สำรองข้อมูลไม่สำเร็จ', 'err');
  }

  async function restore() {
    const r = await api.pickRestore();
    if (!r.ok) { if (!r.canceled) toast(r.error || 'อ่านไฟล์ไม่ได้', 'err'); return; }
    let data;
    try { data = C.migrate(JSON.parse(r.text)); } catch (e) { toast('ไฟล์นี้ไม่ใช่ไฟล์สำรองของโปรแกรม stock หรือไฟล์เสียหาย: ' + e.message, 'err'); return; }
    const ok = await confirmBox('กู้คืนข้อมูล?', '<p>ข้อมูลปัจจุบันจะถูกแทนที่ด้วยไฟล์สำรอง:</p><p><code class="path">' + esc(r.path) + '</code></p>' +
      '<p>ในไฟล์สำรองมี ' + data.products.length + ' เบอร์ · ' + data.entries.length + ' รายการ · ใบสั่งผลิต ' + data.orders.length + ' ใบ</p>' +
      '<p class="hint">โปรแกรมจะเก็บสำเนาข้อมูลปัจจุบันไว้ในโฟลเดอร์ backups ก่อนกู้คืน</p>', 'กู้คืนข้อมูล', true);
    if (!ok) return;
    await saveChain;
    await api.safetyCopy('before-restore');
    saveBlocked = false;
    showFatal('');
    UI.orders.draft = null;
    UI.lg.edit = null; UI.lg.drafts = []; UI.lg.pinned = []; history.clear();
    commitData(data);
    toast('กู้คืนข้อมูลแล้ว', 'ok');
    render();
  }

  /* ---------- export / print ---------- */
  async function excelLedger() {
    toast('กำลังสร้างไฟล์ Excel…');
    await saveChain;
    const year = UI.tab === 'summary' && UI.summary.mode === 'year' ? UI.summary.year : C.beYearOf(C.todayIso());
    const r = await api.excelLedger(D, year);
    if (!r.ok) toast(r.error || 'สร้างไฟล์ Excel ไม่ได้', 'err');
  }

  async function doPrint(title) {
    const old = document.title;
    document.title = title || old;
    try { await api.print(); } finally { document.title = old; }
  }

  /* =====================================================================
   * EVENTS
   * ===================================================================== */
  let pendingCommit = null;

  async function goLedgerAndAdd(type) {
    if (!(await switchTab('ledger'))) return;
    if (!D.products.length) return;
    addDraft(type);
  }

  document.addEventListener('mousedown', async e => {
    const opt = e.target.closest('#combo .opt');
    if (opt) {
      e.preventDefault();
      comboPick(+opt.dataset.i);
      await commitEdit('next');
      return;
    }
    const td = e.target.closest('#sheetBody td[data-c]');
    if (!td) {
      if (G.edit && !e.target.closest('td.editing')) pendingCommit = commitEdit(null);
      return;
    }
    if (td.classList.contains('editing')) return;
    e.preventDefault();
    const key = td.parentElement.dataset.key;
    const c = +td.dataset.c;
    if (G.edit && !(await commitEdit(null))) return;
    select(key, c);
    const s = $('#sheet'); if (s) s.focus({ preventScroll: true });
  });

  document.addEventListener('dblclick', e => {
    const td = e.target.closest('#sheetBody td[data-c]');
    if (!td || G.edit) return;
    select(td.parentElement.dataset.key, +td.dataset.c);
    startEdit(null, true);
  });

  document.addEventListener('click', async e => {
    const tab = e.target.closest('#nav button');
    if (tab) { switchTab(tab.dataset.tab); return; }
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    if (pendingCommit) { const ok = await pendingCommit; pendingCommit = null; if (!ok && UI.tab === 'ledger') return; }
    const id = b.dataset.id;
    switch (b.dataset.act) {
      case 'quick-sale': goLedgerAndAdd('out'); break;
      case 'quick-recv': goLedgerAndAdd('in'); break;
      case 'quick-order': if (await switchTab('orders')) orderNew(); break;
      case 'goto-products': switchTab('products'); break;
      case 'goto-product': G.product = id; G.month = ''; G.q = ''; G.pinned = []; if (UI.tab === 'ledger') render(); else switchTab('ledger'); break;
      case 'add-out': addDraft('out'); break;
      case 'add-in': addDraft('in'); break;
      case 'add-open': addDraft('open'); break;
      case 'row-del': deleteRow(b.dataset.key); break;
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'excel-ledger': excelLedger(); break;
      case 'print': doPrint(UI.tab === 'summary' ? 'สินค้าคงเหลือ' : 'สมุดสต็อก'); break;
      case 'prod-add': readProdDraft(); UI.products.editing = { id: 'new', draft: { code: '', cost: '', open: '', odate: lastYearEnd() } }; UI.products.msgs = null; render(); $('#prodTable tr.editing').scrollIntoView({ block: 'center' }); break;
      case 'prod-edit': { const p = productById(id); UI.products.editing = { id, draft: { code: p.code, cost: String(p.cost) } }; UI.products.msgs = null; render(); break; }
      case 'prod-save': prodSave(); break;
      case 'prod-cancel': UI.products.editing = null; UI.products.msgs = null; render(); break;
      case 'prod-del': prodDelete(id); break;
      case 'prod-bulk': prodBulk(); break;
      case 'prod-ledger': G.product = id; G.month = ''; G.q = ''; switchTab('ledger'); break;
      case 'order-new': orderNew(); break;
      case 'order-open': orderOpen(id); break;
      case 'order-save': saveOrder(false); break;
      case 'order-print': orderPrint(); break;
      case 'order-excel': orderExcel(); break;
      case 'order-post': orderPost(); break;
      case 'order-del': orderDelete(); break;
      case 'settings-save': settingsSave(); break;
      case 'open-folder': api.openFolder(); break;
      case 'change-folder': changeFolder(); break;
      case 'backup': backup(); break;
      case 'restore': restore(); break;
    }
  });

  document.addEventListener('keydown', e => {
    if ($('#dlg').open) return;
    const t = e.target;
    const ctrl = e.ctrlKey || e.metaKey;
    const inSheet = !!(t.closest && t.closest('#sheet'));
    const typing = !inSheet && t.matches && t.matches('input, textarea, select');
    if (ctrl && !typing && !G.edit && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (ctrl && !typing && !G.edit && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); redo(); return; }
    if (inSheet) { onGridKey(e); return; }

    const tr = t.closest && t.closest('#prodTable tr.editing');
    if (tr) {
      if (e.key === 'Enter') {
        e.preventDefault();
        const inputs = $$('input', tr);
        const idx = inputs.indexOf(t);
        if (idx > -1 && idx < inputs.length - 1 && !t.value.trim() && t.name === 'code') return;
        prodSave();
      }
      if (e.key === 'Escape') { e.preventDefault(); UI.products.editing = null; UI.products.msgs = null; render(); }
      return;
    }
    // Order form: Enter / arrows move up and down like Excel
    const li = t.dataset && t.dataset.line;
    if (li !== undefined && (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const next = +li + (e.key === 'ArrowUp' ? -1 : 1);
      const n = $('[data-line="' + next + '"][data-f="' + t.dataset.f + '"]');
      if (n) { n.focus(); n.select(); }
      return;
    }
    if (ctrl && (e.key === 's' || e.key === 'S') && UI.tab === 'orders') { e.preventDefault(); saveOrder(false); }
  });

  document.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'cellEditor') {
      if (G.err) { clearErr(); updateStatus(); }
      if (combo.input === t) updateCombo();
      return;
    }
    if (t.dataset.filter === 'q') {
      G.q = t.value;
      clearTimeout(t._tm);
      t._tm = setTimeout(() => {
        G.pinned = [];
        render();
        const q = $('[data-filter="q"]');
        q.focus();
        q.setSelectionRange(q.value.length, q.value.length);
      }, 300);
      return;
    }
    if (UI.tab === 'orders' && UI.orders.draft) {
      if (t.dataset.o) { UI.orders.draft[t.dataset.o] = t.value; markOrderDirty(); }
      if (t.dataset.line !== undefined) { UI.orders.draft.lines[+t.dataset.line][t.dataset.f] = t.value; markOrderDirty(); }
    }
  });

  document.addEventListener('change', e => {
    const t = e.target;
    if (t.dataset.filter && t.dataset.filter !== 'q') {
      G[t.dataset.filter] = t.value;
      G.pinned = [];
      render();
    }
    if (t.dataset.sum) {
      const k = t.dataset.sum;
      UI.summary[k] = k === 'hideZero' ? t.checked : k === 'year' ? +t.value : t.value;
      render();
    }
  });

  document.addEventListener('scroll', () => { if (combo.input) updateCombo(); }, true);
  window.addEventListener('resize', () => { if (combo.input) updateCombo(); });

  /* ---------- closing the window ---------- */
  if (api.onCloseRequest) {
    api.onCloseRequest(async () => {
      if (api.closeAck) api.closeAck();
      if ($('#dlg').open) return; // a question is already on screen
      if (!(await leaveGuard(true))) return; // user chose to stay
      await saveChain;
      api.closeOk();
    });
  }

  /* ---------- start ---------- */
  async function init() {
    try {
      const r = await api.load();
      if (r.text) {
        D = C.migrate(JSON.parse(r.text));
        if (r.recovered) {
          toast('ไฟล์ข้อมูลหลักเสียหาย โปรแกรมกู้ข้อมูลจากสำเนาล่าสุด (.bak) ให้แล้ว กรุณาตรวจสอบรายการล่าสุด', 'err');
          persist();
        }
      } else if (r.corrupt) {
        saveBlocked = true;
        showFatal('ไฟล์ข้อมูลเสียหายและไม่มีสำเนาให้กู้ — โปรแกรมจะยังไม่บันทึกทับ กรุณาไปที่ "ตั้งค่า" แล้วกด "กู้คืนจากไฟล์สำรอง" (ไฟล์สำรองรายวันอยู่ในโฟลเดอร์ backups)');
        UI.tab = 'settings';
      } else {
        D = C.createEmptyData();
        persist();
      }
    } catch (err) {
      saveBlocked = true;
      showFatal('เปิดข้อมูลไม่ได้: ' + (err && err.message || err) + ' — โปรแกรมจะยังไม่บันทึกทับ กรุณากู้คืนจากไฟล์สำรองในหน้า "ตั้งค่า"');
      UI.tab = 'settings';
    }
    if (!saveBlocked) setSaveState('บันทึกอัตโนมัติแล้ว', 'ok');
    refreshDatalist();
    render();
  }

  window.__stockApp = { get data() { return D; }, UI }; // for automated UI tests
  document.fonts.ready.then(init, init);
})();
