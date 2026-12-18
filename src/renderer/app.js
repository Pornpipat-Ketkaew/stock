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
      print: async () => { window.print(); return { ok: true }; }, onCloseRequest: () => {}, closeOk: () => {}
    };
  }
  const api = window.api;

  /* ---------- state ---------- */
  let D = C.createEmptyData();
  let saveBlocked = false; // true when the data file was unreadable and nothing was recovered
  const UI = {
    tab: 'ledger',
    ledger: { product: '', year: '', month: '', q: '', editing: null, msgs: null, helperOpen: false,
      helper: { code: '', date: '', sales: '', step: '' } },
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

  function toast(text, kind) {
    const el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = text;
    const box = $('#toasts');
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => el.remove(), kind === 'err' ? 9000 : 4500);
  }

  /* ---------- dialog ---------- */
  let dlgResolve = null;
  /** ask({title, html, buttons:[{label, value, cls}]}) -> Promise<{action, fields}> ; Esc = action null */
  function ask(opts) {
    const dlg = $('#dlg');
    $('#dlgTitle').textContent = opts.title || '';
    $('#dlgBody').innerHTML = opts.html || '';
    const bwrap = $('#dlgButtons');
    bwrap.innerHTML = '';
    (opts.buttons || [{ label: 'ตกลง', value: 'ok', cls: 'primary' }]).forEach((b, i, arr) => {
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
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); const p = (opts.buttons || []).find(b => b.cls && b.cls.includes('primary')); if (p) finish(p.value); }
      };
    });
  }

  async function confirmBox(title, html, okLabel, danger) {
    const r = await ask({ title, html, buttons: [
      { label: 'ยกเลิก', value: 'cancel' },
      { label: okLabel || 'ตกลง', value: 'ok', cls: danger ? 'danger' : 'primary', focus: !danger }
    ] });
    return r.action === 'ok';
  }

  function listHtml(items) {
    return '<ul>' + items.map(i => '<li>' + esc(i) + '</li>').join('') + '</ul>';
  }

  /* ---------- saving ---------- */
  let saveChain = Promise.resolve();
  function setSaveState(text, cls) {
    const el = $('#saveState');
    el.textContent = text;
    el.className = 'save-state ' + (cls || '');
  }

  function persist() {
    if (saveBlocked) { setSaveState('ยังไม่บันทึก (ไฟล์ข้อมูลมีปัญหา)', 'err'); return saveChain; }
    const text = JSON.stringify(D, null, 1);
    setSaveState('กำลังบันทึก…');
    saveChain = saveChain.then(() => api.save(text)).then(r => {
      if (r && r.ok) setSaveState('บันทึกแล้ว', 'ok');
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

  function commit(newData) {
    D = newData;
    refreshDatalist();
    persist();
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
    if (tab === UI.tab) return;
    if (!(await leaveGuard())) return;
    UI.tab = tab;
    render();
    view().focus();
  }

  /** Returns false if the user wants to stay (unsaved edits). */
  async function leaveGuard() {
    if (UI.tab === 'orders' && UI.orders.dirty) {
      const r = await ask({ title: 'ใบสั่งผลิตยังไม่ได้บันทึก', html: '<p>มีการแก้ไขใบสั่งผลิตที่ยังไม่ได้บันทึก</p>', buttons: [
        { label: 'ยกเลิก', value: 'cancel' }, { label: 'ไม่บันทึก', value: 'discard', cls: 'danger' },
        { label: 'บันทึก', value: 'save', cls: 'primary', focus: true }] });
      if (r.action === 'save') return saveOrder();
      if (r.action === 'discard') { UI.orders.dirty = false; UI.orders.draft = null; return true; }
      return false;
    }
    const ed = UI.tab === 'ledger' ? UI.ledger.editing : UI.tab === 'products' ? UI.products.editing : null;
    if (ed && rowHasInput()) {
      const ok = await confirmBox('ยังไม่ได้บันทึกแถวที่กำลังแก้ไข', '<p>ต้องการทิ้งข้อมูลในแถวนี้หรือไม่?</p>', 'ทิ้งข้อมูล', true);
      if (!ok) return false;
    }
    UI.ledger.editing = null; UI.ledger.msgs = null;
    UI.products.editing = null; UI.products.msgs = null;
    return true;
  }

  function rowHasInput() {
    const tr = $('tr.editing');
    if (!tr) return false;
    const ed = UI.tab === 'ledger' ? UI.ledger.editing : UI.products.editing;
    if (ed && ed.id !== 'new') return true;
    return $$('input', tr).some(i => i.name !== 'date' && i.name !== 'odate' && i.value.trim());
  }

  function render() {
    $$('.tabs button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === UI.tab)));
    const r = { ledger: renderLedger, products: renderProducts, orders: renderOrders, summary: renderSummary, settings: renderSettings }[UI.tab];
    view().innerHTML = r();
    afterRender();
  }

  function afterRender() {
    const ed = $('tr.editing [data-autofocus]') || $('[data-autofocus]');
    if (ed) { ed.focus(); if (ed.select) ed.select(); }
    if (UI.tab === 'settings') fillSettingsInfo();
  }

  function printHead(title, sub) {
    return '<div class="print-only print-head"><h1>' + esc(title) + '</h1><div>ชื่อสถานประกอบการ ' + esc(D.company.name) +
      ' &nbsp; เลขประจำตัวผู้เสียภาษีอากร ' + esc(D.company.taxId) + '</div>' + (sub ? '<div><b>' + esc(sub) + '</b></div>' : '') +
      '<div class="printed">พิมพ์เมื่อ ' + C.formatDateLong(C.todayIso()) + '</div></div>';
  }

  /* =====================================================================
   * LEDGER
   * ===================================================================== */
  function ledgerFiltered() {
    const f = UI.ledger;
    const q = f.q.trim().toUpperCase();
    return C.sortEntries(D.entries).filter(e => {
      if (f.product && e.productId !== f.product) return false;
      if (f.year) {
        const be = C.beYearOf(e.date);
        if (String(be) !== f.year) return false;
        if (f.month && +e.date.slice(5, 7) !== +f.month) return false;
      }
      if (q) {
        const p = productById(e.productId);
        const hay = [(p && p.code) || '', e.po, e.invoice, e.note].join(' ').toUpperCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function ledgerFilterLabel() {
    const f = UI.ledger;
    const parts = [];
    if (f.product) parts.push('เบอร์ ' + (productById(f.product) || {}).code);
    if (f.year) parts.push((f.month ? 'เดือน ' + C.THAI_MONTHS[f.month - 1] + ' ' : 'ปี ') + f.year);
    if (f.q) parts.push('ค้นหา "' + f.q + '"');
    return parts.join(' · ') || 'ทุกรายการ';
  }

  function renderLedger() {
    const f = UI.ledger;
    const products = C.sortedProducts(D);
    const years = C.yearsInData(D);
    const rows = ledgerFiltered();
    const bal = C.computeBalances(D.entries);
    const negs = C.findNegatives(D.entries);

    let h = '<h1>สมุดสต็อก</h1><p class="lead">ทุกเบอร์อยู่ในตารางเดียว เรียงตามวันที่ · กด "เพิ่มแถว" แล้วพิมพ์ลงในแถวได้เลย · Enter = บันทึกแล้วขึ้นแถวใหม่ · Esc = ยกเลิก</p>';
    h += '<div class="toolbar">';
    h += '<button class="btn primary" data-act="ledger-add" ' + (products.length ? '' : 'disabled') + '>＋ เพิ่มแถว</button>';
    h += '<label class="field"><span>เบอร์</span><select data-filter="product"><option value="">ทุกเบอร์</option>' +
      products.map(p => '<option value="' + esc(p.id) + '"' + (f.product === p.id ? ' selected' : '') + '>' + esc(p.code) + '</option>').join('') + '</select></label>';
    h += '<label class="field"><span>ปี</span><select data-filter="year"><option value="">ทุกปี</option>' +
      years.map(y => '<option' + (f.year === String(y) ? ' selected' : '') + '>' + y + '</option>').join('') + '</select></label>';
    h += '<label class="field"><span>เดือน</span><select data-filter="month"' + (f.year ? '' : ' disabled') + '><option value="">ทั้งปี</option>' +
      C.THAI_MONTHS.map((m, i) => '<option value="' + (i + 1) + '"' + (+f.month === i + 1 ? ' selected' : '') + '>' + m + '</option>').join('') + '</select></label>';
    h += '<label class="field"><span>ค้นหา</span><input data-filter="q" value="' + esc(f.q) + '" placeholder="เลขที่เอกสาร" size="11"></label>';
    h += '<span class="spacer"></span>';
    h += '<button class="btn" data-act="helper-toggle" aria-expanded="' + f.helperOpen + '">🧮 ช่วยคำนวณยอดรับ</button>';
    h += '<button class="btn" data-act="excel-ledger">📗 เปิดใน Excel</button>';
    h += '<button class="btn" data-act="print">🖨 พิมพ์</button>';
    h += '</div>';

    if (f.helperOpen) h += renderHelper(products);

    if (!products.length) {
      h += '<div class="card empty">ยังไม่มีเบอร์โช้คอัพในระบบ<br><br><button class="btn primary" data-act="goto-products">ไปหน้า "เบอร์โช้คอัพ" เพื่อเพิ่มเบอร์แรก</button></div>';
      return h;
    }
    if (negs.length) {
      h += '<div class="banner err" role="alert">⚠ ยอดคงเหลือติดลบ: ' + negs.map(n =>
        '<b>' + esc((productById(n.productId) || {}).code) + '</b> (' + C.fmtNum(n.balance) + ' วันที่ ' + C.formatDate(n.date) + ')').join(', ') +
        ' — ตรวจสอบว่าลืมบันทึกการรับเข้า หรือพิมพ์จำนวนผิดหรือไม่</div>';
    }

    h += printHead('สมุดสต็อก', ledgerFilterLabel());
    h += '<div class="table-wrap"><table class="grid" id="ledgerTable"><thead><tr>' +
      '<th class="rowno c">#</th><th>วัน เดือน ปี</th><th>เบอร์โช้คอัพ</th><th>เลขที่ใบสั่งผลิต</th><th>เลขที่ใบกำกับภาษี</th>' +
      '<th class="n">จ่าย/ตัว</th><th class="n">รับ/ตัว</th><th class="n">คงเหลือ/ตัว</th><th class="actions noprint"></th></tr></thead><tbody>';
    const ed = f.editing;
    rows.forEach((e, i) => {
      if (ed && ed.id === e.id) { h += ledgerEditRow(ed.draft, i + 1); return; }
      const p = productById(e.productId);
      const b = bal.get(e.id);
      h += '<tr class="' + e.type + '" data-id="' + esc(e.id) + '">' +
        '<td class="rowno c">' + (i + 1) + '</td>' +
        '<td>' + C.formatDate(e.date) + '</td>' +
        '<td>' + esc(p ? p.code : '?') + '</td>' +
        '<td>' + (e.type === 'open' ? '<span class="tag">ยอดยกมา</span>' : esc(e.po)) + '</td>' +
        '<td>' + esc(e.invoice) + '</td>' +
        '<td class="n">' + (e.type === 'out' ? C.fmtNum(e.qty) : '') + '</td>' +
        '<td class="n">' + (e.type !== 'out' ? C.fmtNum(e.qty) : '') + '</td>' +
        '<td class="n bal' + (b < 0 ? ' neg' : '') + '">' + C.fmtNum(b) + '</td>' +
        '<td class="actions noprint"><button class="btn small" data-act="ledger-edit" data-id="' + esc(e.id) + '">แก้ไข</button> ' +
        '<button class="btn small danger" data-act="ledger-del" data-id="' + esc(e.id) + '">ลบ</button></td></tr>';
    });
    if (ed && ed.id === 'new') h += ledgerEditRow(ed.draft, rows.length + 1);
    if (!rows.length && !ed) h += '<tr><td colspan="9" class="empty">ไม่มีรายการ' + (D.entries.length ? 'ตามตัวกรองนี้' : ' — กด "＋ เพิ่มแถว" เพื่อเริ่มบันทึก') + '</td></tr>';
    h += '</tbody>';
    if (f.product) {
      const p = productById(f.product);
      const sumIn = rows.reduce((s, e) => s + (e.type !== 'out' ? e.qty : 0), 0);
      const sumOut = rows.reduce((s, e) => s + (e.type === 'out' ? e.qty : 0), 0);
      h += '<tfoot><tr><td></td><td colspan="4">รวม ' + esc(p ? p.code : '') + '</td><td class="n">' + C.fmtNum(sumOut) + '</td><td class="n">' +
        C.fmtNum(sumIn) + '</td><td class="n">' + C.fmtNum(C.balanceAsOf(D.entries, f.product)) + '</td><td class="noprint"></td></tr></tfoot>';
    }
    h += '</table></div>';
    return h;
  }

  function ledgerEditRow(d, no) {
    const isOpen = d.type === 'open';
    let h = '<tr class="editing" data-id="' + esc(d.id || 'new') + '">' +
      '<td class="rowno c">' + no + '</td>' +
      '<td><input name="date" value="' + esc(d.date) + '" placeholder="5-1-69" aria-label="วัน เดือน ปี" size="9"' + (d.focus === 'date' ? ' data-autofocus' : '') + '></td>' +
      '<td><input name="code" list="productCodes" value="' + esc(d.code) + '" aria-label="เบอร์โช้คอัพ" size="12" autocomplete="off"' + (d.focus === 'code' ? ' data-autofocus' : '') + '></td>' +
      '<td>' + (isOpen ? '<span class="tag">ยอดยกมา</span>' : '<input name="po" value="' + esc(d.po) + '" placeholder="SH0xx" aria-label="เลขที่ใบสั่งผลิต" size="9">') + '</td>' +
      '<td>' + (isOpen ? '' : '<input name="invoice" value="' + esc(d.invoice) + '" placeholder="76/38" aria-label="เลขที่ใบกำกับภาษี" size="9">') + '</td>' +
      '<td>' + (isOpen ? '' : '<input name="outQty" class="num" value="' + esc(d.outQty) + '" inputmode="numeric" aria-label="จ่าย/ตัว" size="5"' + (d.focus === 'outQty' ? ' data-autofocus' : '') + '>') + '</td>' +
      '<td><input name="inQty" class="num" value="' + esc(d.inQty) + '" inputmode="numeric" aria-label="' + (isOpen ? 'ยอดยกมา' : 'รับ/ตัว') + '" size="5"' + (d.focus === 'inQty' ? ' data-autofocus' : '') + '></td>' +
      '<td class="n hint">อัตโนมัติ</td>' +
      '<td class="actions noprint"><button class="btn small green" data-act="ledger-save">✓ บันทึก</button> <button class="btn small" data-act="ledger-cancel">ยกเลิก</button></td></tr>';
    const m = UI.ledger.msgs;
    if (m && m.length) h += '<tr class="row-msg"><td></td><td colspan="8" role="alert">' + m.map(esc).join('<br>') + '</td></tr>';
    return h;
  }

  function readLedgerDraft() {
    const tr = $('#ledgerTable tr.editing');
    const ed = UI.ledger.editing;
    if (!tr || !ed) return ed && ed.draft;
    const v = n => { const el = $('[name="' + n + '"]', tr); return el ? el.value : ''; };
    Object.assign(ed.draft, { date: v('date'), code: v('code'), po: v('po'), invoice: v('invoice'), outQty: v('outQty'), inQty: v('inQty') });
    return ed.draft;
  }

  function lastUsedDate() {
    const moves = D.entries.filter(e => e.type !== 'open'); // opening balances are dated last year
    if (!moves.length) return C.formatDate(C.todayIso());
    const last = moves.reduce((a, b) => ((a.seq || 0) > (b.seq || 0) ? a : b));
    return C.formatDate(last.date);
  }

  function ledgerAdd(prefill) {
    if (UI.ledger.editing && UI.ledger.editing.id !== 'new') readLedgerDraft();
    const pf = prefill || {};
    UI.ledger.editing = { id: 'new', draft: Object.assign({
      id: '', date: lastUsedDate(), code: UI.ledger.product ? (productById(UI.ledger.product) || {}).code || '' : '',
      po: '', invoice: '', outQty: '', inQty: '', type: '', focus: 'date'
    }, pf) };
    UI.ledger.msgs = null;
    render();
    const tr = $('#ledgerTable tr.editing');
    if (tr) tr.scrollIntoView({ block: 'center' });
  }

  function ledgerEdit(id) {
    const e = D.entries.find(x => x.id === id);
    if (!e) return;
    const p = productById(e.productId);
    UI.ledger.editing = { id, draft: {
      id, seq: e.seq, orderId: e.orderId, note: e.note, type: e.type === 'open' ? 'open' : '',
      date: C.formatDate(e.date), code: p ? p.code : '', po: e.po, invoice: e.invoice,
      outQty: e.type === 'out' ? String(e.qty) : '', inQty: e.type !== 'out' ? String(e.qty) : '', focus: 'date'
    } };
    UI.ledger.msgs = null;
    render();
  }

  /** Ask to create a product that does not exist yet. Returns the product or null. */
  async function askCreateProduct(code, base) {
    const r = await ask({
      title: 'เพิ่มเบอร์ใหม่?',
      html: '<p>ยังไม่มีเบอร์ <b>' + esc(code) + '</b> ในระบบ ต้องการเพิ่มเป็นเบอร์ใหม่หรือไม่?</p>' +
        '<label for="dlgCost">ราคาทุน/ตัว (บาท) — แก้ไขภายหลังได้</label><input id="dlgCost" name="cost" class="num" inputmode="decimal" value="">',
      buttons: [{ label: 'ยกเลิก', value: 'cancel' }, { label: 'เพิ่มเบอร์ ' + code, value: 'ok', cls: 'primary' }]
    });
    if (r.action !== 'ok') return null;
    const v = C.validateProduct(base || D, code, r.fields.cost);
    if (v.errors.length) { toast(v.errors.join(' / '), 'err'); return null; }
    return { id: C.uid(), code: v.code, cost: v.cost };
  }

  async function ledgerSave() {
    const ed = UI.ledger.editing;
    if (!ed) return;
    const d = readLedgerDraft();
    const code = C.normalizeCode(d.code);
    if (!code) { UI.ledger.msgs = ['กรุณาใส่เบอร์โช้คอัพ']; d.focus = 'code'; render(); return; }
    let data = D;
    let product = C.findProductByCode(D, code);
    if (!product) {
      product = await askCreateProduct(code);
      if (!product) { d.focus = 'code'; render(); return; }
      data = Object.assign({}, D, { products: D.products.concat([product]) });
    }
    const res = C.validateEntry(data, {
      id: ed.id === 'new' ? '' : ed.id, seq: d.seq, orderId: d.orderId, note: d.note, type: d.type,
      date: d.date, productId: product.id, inQty: d.inQty, outQty: d.outQty, po: d.po, invoice: d.invoice
    });
    if (res.errors.length) {
      UI.ledger.msgs = res.errors;
      if (data !== D) D = data, refreshDatalist(), persist(); // keep the newly created product
      render();
      return;
    }
    if (res.warnings.length) {
      const ok = await confirmBox('ตรวจสอบก่อนบันทึก', '<p>พบสิ่งที่ควรตรวจสอบ:</p>' + listHtml(res.warnings) + '<p>ต้องการบันทึกต่อหรือไม่?</p>', 'บันทึกต่อ');
      if (!ok) { if (data !== D) { D = data; refreshDatalist(); persist(); } render(); return; }
    }
    const entry = res.entry;
    const next = Object.assign({}, data);
    if (ed.id === 'new') {
      entry.seq = data.nextSeq;
      next.nextSeq = data.nextSeq + 1;
      next.entries = data.entries.concat([entry]);
    } else {
      next.entries = data.entries.map(x => (x.id === entry.id ? entry : x));
    }
    commit(next);
    UI.ledger.msgs = null;
    const visible = ledgerFiltered().some(x => x.id === entry.id);
    if (!visible) toast('บันทึกแล้ว (ไม่แสดงในตารางเพราะตัวกรองที่เลือกอยู่)');
    if (ed.id === 'new') {
      // continuous entry: open the next row with the same date
      UI.ledger.editing = { id: 'new', draft: { id: '', date: C.formatDate(entry.date), code: UI.ledger.product ? product.code : '', po: '', invoice: '', outQty: '', inQty: '', type: '', focus: UI.ledger.product ? 'outQty' : 'code' } };
    } else {
      UI.ledger.editing = null;
      toast('แก้ไขแล้ว', 'ok');
    }
    render();
    const tr = $('#ledgerTable tr.editing');
    if (tr) tr.scrollIntoView({ block: 'center' });
  }

  async function ledgerDelete(id) {
    const e = D.entries.find(x => x.id === id);
    if (!e) return;
    const p = productById(e.productId);
    const desc = C.formatDate(e.date) + ' · ' + (p ? p.code : '') + ' · ' +
      (e.type === 'out' ? 'จ่าย ' : e.type === 'in' ? 'รับ ' : 'ยอดยกมา ') + C.fmtNum(e.qty) + ' ตัว' +
      (e.po ? ' · ' + e.po : '') + (e.invoice ? ' · ใบกำกับ ' + e.invoice : '');
    const ok = await confirmBox('ลบรายการ?', '<p>ต้องการลบรายการนี้หรือไม่?</p><p><b>' + esc(desc) + '</b></p>', 'ลบรายการ', true);
    if (!ok) return;
    commit(Object.assign({}, D, { entries: D.entries.filter(x => x.id !== id) }));
    toast('ลบรายการแล้ว');
    render();
  }

  /* ---- receipt helper ---- */
  function renderHelper() {
    const hp = UI.ledger.helper;
    const step = hp.step || String(D.settings.roundStep);
    return '<div class="card noprint" id="helper"><h2>ช่วยคำนวณยอดรับเข้า</h2>' +
      '<p class="hint">ใส่ยอดขายรวมที่ทราบล่วงหน้า (เช่น ยอดขายทั้งเดือน) โปรแกรมจะแนะนำจำนวนที่ต้องรับเข้า ปัดขึ้นตามหลักที่เลือก เพื่อไม่ให้ยอดคงเหลือติดลบ</p>' +
      '<div class="helper">' +
      '<label>เบอร์โช้คอัพ<input name="hcode" list="productCodes" value="' + esc(hp.code) + '" autocomplete="off"></label>' +
      '<label>ยอดคงเหลือ ณ วันที่<input name="hdate" value="' + esc(hp.date || C.formatDate(C.todayIso())) + '" placeholder="5-1-69"></label>' +
      '<label>ยอดขายรวม (ตัว)<input name="hsales" class="num" inputmode="numeric" value="' + esc(hp.sales) + '"></label>' +
      '<label>ปัดขึ้นทีละ<select name="hstep">' + ['50', '100', '200', '500'].concat([String(D.settings.roundStep)])
        .filter((v, i, a) => a.indexOf(v) === i).map(v => '<option' + (v === step ? ' selected' : '') + '>' + v + '</option>').join('') + '</select></label>' +
      '<div class="result" id="helperResult" aria-live="polite">' + helperResult() + '</div></div></div>';
  }

  function helperResult() {
    const hp = UI.ledger.helper;
    if (!hp.code || hp.sales === '') return '<span class="hint">ใส่เบอร์และยอดขายเพื่อดูคำแนะนำ</span>';
    const p = C.findProductByCode(D, hp.code);
    if (!p) return '<span class="hint">ยังไม่มีเบอร์ ' + esc(C.normalizeCode(hp.code)) + '</span>';
    const pd = C.parseDate(hp.date || C.formatDate(C.todayIso()));
    if (!pd.ok) return '<span class="hint">' + esc(pd.error) + '</span>';
    const balance = C.balanceAsOf(D.entries, p.id, pd.iso);
    const s = C.suggestReceipt(balance, hp.sales, hp.step || D.settings.roundStep);
    if (!s.ok) return '<span class="hint">' + esc(s.error) + '</span>';
    return 'คงเหลือ ' + C.fmtNum(balance) + ' ตัว · ขาย ' + C.fmtNum(C.toInt(hp.sales)) + ' ตัว → ควรรับเข้า <span class="big">' + C.fmtNum(s.qty) + '</span> ตัว' +
      ' (รวมเป็น ' + C.fmtNum(s.after) + ' · หลังขายเหลือ ' + C.fmtNum(s.remainAfterSales) + ') ' +
      (s.qty > 0 ? '<button class="btn green small" data-act="helper-use">＋ เพิ่มเป็นแถวรับเข้า</button>' : '<span class="tag green">ไม่ต้องรับเพิ่ม</span>');
  }

  /* =====================================================================
   * PRODUCTS
   * ===================================================================== */
  function renderProducts() {
    const list = C.sortedProducts(D);
    const ed = UI.products.editing;
    let h = '<h1>เบอร์โช้คอัพ</h1><p class="lead">รายการสินค้าและราคาทุนต่อตัว · เพิ่มเบอร์ใหม่พร้อมยอดยกมาได้ในแถวเดียว</p>';
    h += '<div class="toolbar"><button class="btn primary" data-act="prod-add">＋ เพิ่มเบอร์ใหม่</button>' +
      '<button class="btn" data-act="prod-bulk">📋 เพิ่มหลายเบอร์ (วางจาก Excel)</button><span class="spacer"></span>' +
      '<span class="hint">ทั้งหมด ' + list.length + ' เบอร์</span></div>';
    h += '<div class="table-wrap"><table class="grid" id="prodTable"><thead><tr><th class="rowno c">#</th><th>เบอร์โช้คอัพ</th><th class="n">ราคาทุน/ตัว (บาท)</th>' +
      '<th class="n">คงเหลือปัจจุบัน</th><th class="n">มูลค่า (บาท)</th><th class="n">จำนวนรายการ</th><th class="actions"></th></tr></thead><tbody>';
    list.forEach((p, i) => {
      if (ed && ed.id === p.id) { h += prodEditRow(ed.draft, i + 1, false); return; }
      const q = C.balanceAsOf(D.entries, p.id);
      const n = D.entries.filter(e => e.productId === p.id).length;
      h += '<tr><td class="rowno c">' + (i + 1) + '</td><td><b>' + esc(p.code) + '</b></td><td class="n">' + C.fmtMoney(p.cost) +
        (p.cost ? '' : ' <span class="tag amber">ยังไม่ใส่ราคา</span>') + '</td>' +
        '<td class="n' + (q < 0 ? ' neg' : '') + '">' + C.fmtNum(q) + '</td><td class="n">' + C.fmtMoney(q * p.cost) + '</td><td class="n">' + n + '</td>' +
        '<td class="actions"><button class="btn small" data-act="prod-ledger" data-id="' + esc(p.id) + '">ดูสมุดสต็อก</button> ' +
        '<button class="btn small" data-act="prod-edit" data-id="' + esc(p.id) + '">แก้ไข</button> ' +
        '<button class="btn small danger" data-act="prod-del" data-id="' + esc(p.id) + '">ลบ</button></td></tr>';
    });
    if (ed && ed.id === 'new') h += prodEditRow(ed.draft, list.length + 1, true);
    if (!list.length && !ed) h += '<tr><td colspan="7" class="empty">ยังไม่มีเบอร์โช้คอัพ — กด "＋ เพิ่มเบอร์ใหม่"</td></tr>';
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
    h += '<td class="actions"><button class="btn small green" data-act="prod-save">✓ บันทึก</button> <button class="btn small" data-act="prod-cancel">ยกเลิก</button></td></tr>';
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
      commit(next);
      toast('เพิ่มเบอร์ ' + p.code + ' แล้ว', 'ok');
      UI.products.editing = { id: 'new', draft: { code: '', cost: d.cost, open: '', odate: d.odate } }; // continuous entry
    } else {
      const oldCode = productById(ed.id).code;
      next.products = D.products.map(p => (p.id === ed.id ? Object.assign({}, p, { code: v.code, cost: v.cost }) : p));
      if (oldCode !== v.code) { // keep production orders pointing at the renamed code
        next.orders = D.orders.map(o => Object.assign({}, o, { lines: o.lines.map(l => (l.code === oldCode ? { code: v.code, qty: l.qty } : l)) }));
        UI.orders.draft = null;
      }
      commit(next);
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
    commit(Object.assign({}, D, { products: D.products.filter(x => x.id !== id), entries: D.entries.filter(e => e.productId !== id) }));
    if (UI.ledger.product === id) UI.ledger.product = '';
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
    commit(Object.assign({}, D, { products: tmp.products, entries: D.entries.concat(entries), nextSeq: seq }));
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
    let h = '<h1>ใบสั่งผลิตโช้คอัพ</h1><p class="lead">ใบสั่งผลิตเก็บไว้ในโปรแกรม เปิดแก้ไข พิมพ์ หรือเปิดใน Excel ได้ · กด "รับเข้าสต็อก" เพื่อบันทึกยอดรับลงสมุดสต็อกด้วยเลขที่ใบสั่งผลิตเดียวกัน</p>';
    h += '<div class="orders"><div class="order-list noprint" role="list"><div style="padding:10px"><button class="btn primary" data-act="order-new" style="width:100%">＋ ใบสั่งผลิตใหม่</button></div>';
    if (d.isNew) h += '<button aria-current="true" role="listitem"><div class="no">' + esc(d.no || 'ใบใหม่') + ' <span class="tag amber">ยังไม่บันทึก</span></div><div class="meta">' + esc(d.date) + '</div></button>';
    for (const x of sortedOrders()) {
      h += '<button role="listitem" data-act="order-open" data-id="' + esc(x.id) + '"' + (x.id === d.id ? ' aria-current="true"' : '') + '><div class="no">' + esc(x.no) + ' ' +
        (x.postedAt ? '<span class="tag green">รับเข้าสต็อกแล้ว</span>' : '<span class="tag">ยังไม่รับเข้า</span>') + '</div>' +
        '<div class="meta">' + C.formatDate(x.date) + ' · ' + x.lines.filter(l => l.code).length + ' รายการ · ' + C.fmtNum(C.orderTotal(x)) + ' ตัว</div></button>';
    }
    if (!D.orders.length && !d.isNew) h += '<div class="empty">ยังไม่มีใบสั่งผลิต</div>';
    h += '</div><div>';
    h += '<div class="order-tools noprint">' +
      '<button class="btn primary" data-act="order-save">💾 บันทึก</button>' +
      '<button class="btn" data-act="order-print">🖨 พิมพ์</button>' +
      '<button class="btn" data-act="order-excel">📗 เปิดใน Excel</button>' +
      '<button class="btn green" data-act="order-post">📥 รับเข้าสต็อก</button>' +
      '<span class="spacer" style="flex:1"></span>' +
      (d.isNew ? '' : '<button class="btn danger" data-act="order-del">ลบใบนี้</button>') +
      '<span id="orderDirty" class="hint">' + (o.dirty ? '● ยังไม่บันทึก' : '') + '</span></div>';
    if (d.postedAt) h += '<div class="banner info noprint">รับเข้าสต็อกแล้วเมื่อ ' + C.formatDate(d.postedAt) + ' — ถ้าแก้ไขจำนวน ให้กด "รับเข้าสต็อก" อีกครั้งเพื่ออัปเดตสมุดสต็อก</div>';
    if (o.msgs && o.msgs.length) h += '<div class="banner err noprint" role="alert">' + o.msgs.map(esc).join('<br>') + '</div>';
    h += '<div class="paper" id="orderPaper"><div class="title">ใบสั่งผลิตโช้คอัพ</div>' +
      '<div class="line"><label for="oDate">วันที่</label><input class="dot" id="oDate" data-o="date" value="' + esc(d.date) + '" placeholder="19-5-69">' +
      '<label for="oNo">เลขที่ใบสั่งผลิต</label><input class="dot" id="oNo" data-o="no" value="' + esc(d.no) + '"></div>' +
      '<div class="line"><label for="oBy">ผู้สั่งผลิต</label><input class="dot" id="oBy" data-o="orderedBy" value="' + esc(d.orderedBy) + '"></div>' +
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
    commit(Object.assign({}, D, { orders: exists ? D.orders.map(x => (x.id === res.order.id ? res.order : x)) : D.orders.concat([res.order]) }));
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
      buttons: [{ label: 'ยกเลิก', value: 'cancel' }, { label: 'ยืนยันรับเข้าสต็อก', value: 'ok', cls: 'primary green' }]
    });
    if (r.action !== 'ok') return;
    const pd = C.parseDate(r.fields.date);
    if (!pd.ok) { toast('วันที่รับเข้า: ' + pd.error, 'err'); return; }
    let data = D;
    if (unknown.length) data = Object.assign({}, D, { products: D.products.concat(unknown.map(code => ({ id: C.uid(), code, cost: 0 }))) });
    try {
      data = C.postOrderToLedger(data, order, pd.iso);
    } catch (err) { toast(err.message, 'err'); return; }
    commit(data);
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
    commit(Object.assign({}, D, { orders: D.orders.filter(x => x.id !== order.id), entries }));
    UI.orders.draft = null; UI.orders.currentId = null; UI.orders.dirty = false;
    toast('ลบใบสั่งผลิต ' + order.no + ' แล้ว');
    render();
  }

  /* =====================================================================
   * SUMMARY (combined page for all products)
   * ===================================================================== */
  function renderSummary() {
    const s = UI.summary;
    const asOf = s.mode === 'year' ? C.yearEndIso(s.year) : C.todayIso();
    const sum = C.stockSummary(D, asOf);
    const years = C.yearsInData(D);
    const fromIso = s.mode === 'year' ? (s.year - C.BE_OFFSET) + '-01-01' : null;
    const rows = s.hideZero ? sum.rows.filter(r => r.qty !== 0) : sum.rows;
    let h = '<h1>คงเหลือ / สรุปรายปี</h1><p class="lead">หน้ารวมทุกเบอร์ สำหรับพิมพ์หรือส่งบัญชี</p>';
    h += '<div class="toolbar"><label class="field"><span>แสดง</span><select data-sum="mode"><option value="year"' + (s.mode === 'year' ? ' selected' : '') + '>คงเหลือ ณ 31 ธันวาคม ของปี</option>' +
      '<option value="today"' + (s.mode === 'today' ? ' selected' : '') + '>คงเหลือ ณ วันนี้</option></select></label>';
    if (s.mode === 'year') h += '<label class="field"><span>ปี พ.ศ.</span><select data-sum="year">' + years.map(y => '<option' + (y === s.year ? ' selected' : '') + '>' + y + '</option>').join('') + '</select></label>';
    h += '<label class="field"><input type="checkbox" data-sum="hideZero"' + (s.hideZero ? ' checked' : '') + '> <span>ซ่อนเบอร์ที่เหลือ 0</span></label>';
    h += '<span class="spacer"></span><button class="btn" data-act="excel-ledger">📗 เปิดใน Excel</button><button class="btn primary" data-act="print">🖨 พิมพ์หน้านี้</button></div>';
    const title = 'สินค้าคงเหลือ ณ วันที่ ' + C.formatDateLong(asOf);
    h += printHead('รายงานสินค้าคงเหลือ', title);
    h += '<div class="card noprint" style="display:flex;gap:30px;flex-wrap:wrap"><div><div class="hint">' + esc(title) + '</div><div style="font-size:1.5rem;font-weight:700">' +
      C.fmtNum(sum.totalQty) + ' ตัว</div></div><div><div class="hint">มูลค่ารวม</div><div style="font-size:1.5rem;font-weight:700">' + C.fmtMoney(sum.totalValue) + ' บาท</div></div>' +
      '<div><div class="hint">จำนวนเบอร์</div><div style="font-size:1.5rem;font-weight:700">' + sum.rows.length + '</div></div></div>';
    h += '<div class="table-wrap"><table class="grid"><thead><tr><th class="c">ลำดับ</th><th>เบอร์โช้คอัพ</th>' +
      (fromIso ? '<th class="n">รับเข้าในปี</th><th class="n">จ่ายในปี</th>' : '') +
      '<th class="n">จำนวนคงเหลือ (ตัว)</th><th class="n">ราคาทุน/ตัว (บาท)</th><th class="n">มูลค่า (บาท)</th></tr></thead><tbody>';
    rows.forEach((r, i) => {
      const mv = fromIso ? C.movement(D.entries, r.productId, fromIso, asOf) : null;
      h += '<tr><td class="c">' + (i + 1) + '</td><td>' + esc(r.code) + '</td>' +
        (mv ? '<td class="n">' + C.fmtNum(mv.in) + '</td><td class="n">' + C.fmtNum(mv.out) + '</td>' : '') +
        '<td class="n' + (r.qty < 0 ? ' neg' : '') + '">' + C.fmtNum(r.qty) + '</td><td class="n">' + C.fmtMoney(r.cost) + '</td><td class="n">' + C.fmtMoney(r.value) + '</td></tr>';
    });
    if (!rows.length) h += '<tr><td colspan="7" class="empty">ไม่มีข้อมูล</td></tr>';
    h += '</tbody><tfoot><tr><td></td><td>รวม</td>' + (fromIso ? '<td></td><td></td>' : '') + '<td class="n">' + C.fmtNum(sum.totalQty) + '</td><td></td><td class="n">' + C.fmtMoney(sum.totalValue) + '</td></tr></tfoot></table></div>';
    return h;
  }

  /* =====================================================================
   * SETTINGS
   * ===================================================================== */
  function renderSettings() {
    let h = '<h1>ตั้งค่า / สำรองข้อมูล</h1><p class="lead">ข้อมูลทั้งหมดเก็บในเครื่องนี้เป็นไฟล์เดียว และสำรองอัตโนมัติทุกวัน</p>';
    h += '<div class="card"><h2>ข้อมูลบริษัท (แสดงบนรายงานและใบสั่งผลิต)</h2><div class="form-grid">' +
      '<label for="sCo">ชื่อสถานประกอบการ</label><input id="sCo" data-set="name" value="' + esc(D.company.name) + '">' +
      '<label for="sTax">เลขประจำตัวผู้เสียภาษี</label><input id="sTax" data-set="taxId" value="' + esc(D.company.taxId) + '" inputmode="numeric" maxlength="13">' +
      '<label for="sStep">ช่วยคำนวณ: ปัดขึ้นทีละ</label><input id="sStep" data-set="roundStep" class="num" value="' + esc(D.settings.roundStep) + '" inputmode="numeric" style="max-width:140px">' +
      '<label for="sSh">เลขที่ใบสั่งผลิตล่าสุดบนกระดาษ</label><div><input id="sSh" data-set="lastOrderBaseline" class="num" value="' + esc(D.settings.lastOrderBaseline) + '" inputmode="numeric" style="max-width:140px"> ' +
      '<span class="hint">เช่น 29 = SH029 ใบถัดไปจะเป็น ' + esc(C.nextOrderNo(D)) + '</span></div>' +
      '</div><div class="toolbar" style="margin-top:12px"><button class="btn primary" data-act="settings-save">💾 บันทึกการตั้งค่า</button></div></div>';
    h += '<div class="card"><h2>ที่เก็บข้อมูล</h2><p>ไฟล์ข้อมูล: <code class="path" id="infoFile">…</code></p>' +
      '<p class="hint">สำรองอัตโนมัติรายวันที่: <code class="path" id="infoBackup">…</code> (เก็บ 60 วันล่าสุด)</p>' +
      '<div class="toolbar"><button class="btn" data-act="open-folder">📂 เปิดโฟลเดอร์ข้อมูล</button><button class="btn" data-act="change-folder">เปลี่ยนโฟลเดอร์เก็บข้อมูล…</button></div></div>';
    h += '<div class="card"><h2>สำรอง / กู้คืนข้อมูล</h2><p class="hint">แนะนำให้กด "สำรองข้อมูล" เก็บไว้ในแฟลชไดรฟ์หรือ Google Drive เป็นประจำ (เช่น ทุกสิ้นเดือน)</p>' +
      '<div class="toolbar"><button class="btn green" data-act="backup">💾 สำรองข้อมูลเป็นไฟล์…</button><button class="btn danger" data-act="restore">กู้คืนจากไฟล์สำรอง…</button></div></div>';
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
    const step = C.toInt(g('roundStep'));
    const base = C.toInt(g('lastOrderBaseline'));
    const tax = g('taxId').trim();
    const errs = [];
    if (!g('name').trim()) errs.push('กรุณาใส่ชื่อสถานประกอบการ');
    if (tax && !/^\d{13}$/.test(tax)) errs.push('เลขประจำตัวผู้เสียภาษีต้องเป็นตัวเลข 13 หลัก');
    if (!(step > 0)) errs.push('ค่าปัดขึ้นต้องเป็นจำนวนเต็มมากกว่า 0');
    if (!(base >= 0)) errs.push('เลขที่ใบสั่งผลิตล่าสุดต้องเป็นตัวเลข');
    if (errs.length) { toast(errs.join(' / '), 'err'); return; }
    commit(Object.assign({}, D, { company: { name: g('name').trim(), taxId: tax }, settings: Object.assign({}, D.settings, { roundStep: step, lastOrderBaseline: base }) }));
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
    UI.ledger.editing = null;
    commit(data);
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
  document.addEventListener('click', async e => {
    const tab = e.target.closest('.tabs button');
    if (tab) { switchTab(tab.dataset.tab); return; }
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const id = b.dataset.id;
    switch (b.dataset.act) {
      case 'ledger-add': ledgerAdd(); break;
      case 'ledger-edit':
        if (UI.ledger.editing && rowHasInput() && !(await confirmBox('ทิ้งแถวที่กำลังแก้ไข?', '<p>แถวที่กำลังแก้ไขยังไม่ได้บันทึก</p>', 'ทิ้งข้อมูล', true))) return;
        ledgerEdit(id); break;
      case 'ledger-del': ledgerDelete(id); break;
      case 'ledger-save': ledgerSave(); break;
      case 'ledger-cancel': UI.ledger.editing = null; UI.ledger.msgs = null; render(); break;
      case 'helper-toggle': readLedgerDraft(); UI.ledger.helperOpen = !UI.ledger.helperOpen; render(); break;
      case 'helper-use': {
        const hp = UI.ledger.helper;
        const p = C.findProductByCode(D, hp.code);
        const pd = C.parseDate(hp.date || C.formatDate(C.todayIso()));
        const s = C.suggestReceipt(C.balanceAsOf(D.entries, p.id, pd.iso), hp.sales, hp.step || D.settings.roundStep);
        ledgerAdd({ code: p.code, inQty: String(s.qty), date: C.formatDate(pd.iso), focus: 'date' });
        break;
      }
      case 'goto-products': switchTab('products'); break;
      case 'excel-ledger': excelLedger(); break;
      case 'print': doPrint(UI.tab === 'summary' ? 'สินค้าคงเหลือ' : 'สมุดสต็อก'); break;
      case 'prod-add': readProdDraft(); UI.products.editing = { id: 'new', draft: { code: '', cost: '', open: '', odate: lastYearEnd() } }; UI.products.msgs = null; render(); $('#prodTable tr.editing').scrollIntoView({ block: 'center' }); break;
      case 'prod-edit': { const p = productById(id); UI.products.editing = { id, draft: { code: p.code, cost: String(p.cost) } }; UI.products.msgs = null; render(); break; }
      case 'prod-save': prodSave(); break;
      case 'prod-cancel': UI.products.editing = null; UI.products.msgs = null; render(); break;
      case 'prod-del': prodDelete(id); break;
      case 'prod-bulk': prodBulk(); break;
      case 'prod-ledger': UI.ledger.product = id; UI.ledger.year = ''; UI.ledger.month = ''; UI.ledger.q = ''; switchTab('ledger'); break;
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

  document.addEventListener('dblclick', e => {
    if (UI.tab !== 'ledger' || UI.ledger.editing) return;
    const tr = e.target.closest('#ledgerTable tbody tr[data-id]');
    if (tr) ledgerEdit(tr.dataset.id);
  });

  document.addEventListener('keydown', e => {
    if ($('#dlg').open) return;
    const tr = e.target.closest && e.target.closest('tr.editing');
    if (tr) {
      const inLedger = !!tr.closest('#ledgerTable');
      if (e.key === 'Enter') {
        e.preventDefault();
        // Excel-like: Enter moves to the next cell until a quantity is typed, then saves
        const inputs = $$('input', tr);
        const hasQty = inLedger ? inputs.some(i => (i.name === 'inQty' || i.name === 'outQty') && i.value.trim()) : true;
        const idx = inputs.indexOf(e.target);
        if (!hasQty && idx > -1 && idx < inputs.length - 1) { inputs[idx + 1].focus(); inputs[idx + 1].select(); return; }
        inLedger ? ledgerSave() : prodSave();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (inLedger) { UI.ledger.editing = null; UI.ledger.msgs = null; } else { UI.products.editing = null; UI.products.msgs = null; }
        render();
      }
      return;
    }
    // Order form: Enter moves down like Excel
    const li = e.target.dataset && e.target.dataset.line;
    if (li !== undefined && (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const next = +li + (e.key === 'ArrowUp' ? -1 : 1);
      const t = $('[data-line="' + next + '"][data-f="' + e.target.dataset.f + '"]');
      if (t) { t.focus(); t.select(); }
      return;
    }
    if (e.ctrlKey && (e.key === 's' || e.key === 'S') && UI.tab === 'orders') { e.preventDefault(); saveOrder(false); }
  });

  document.addEventListener('input', e => {
    const t = e.target;
    if (t.dataset.filter === 'q') {
      UI.ledger.q = t.value;
      clearTimeout(t._tm);
      t._tm = setTimeout(() => { readLedgerDraft(); render(); const q = $('[data-filter="q"]'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }, 250);
      return;
    }
    if (t.closest('#helper')) {
      const hp = UI.ledger.helper;
      if (t.name === 'hcode') hp.code = t.value;
      if (t.name === 'hdate') hp.date = t.value;
      if (t.name === 'hsales') hp.sales = t.value;
      $('#helperResult').innerHTML = helperResult();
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
      readLedgerDraft();
      UI.ledger[t.dataset.filter] = t.value;
      if (t.dataset.filter === 'year' && !t.value) UI.ledger.month = '';
      render();
    }
    if (t.name === 'hstep') { UI.ledger.helper.step = t.value; $('#helperResult').innerHTML = helperResult(); }
    if (t.dataset.sum) {
      const k = t.dataset.sum;
      UI.summary[k] = k === 'hideZero' ? t.checked : k === 'year' ? +t.value : t.value;
      render();
    }
  });

  /* ---------- closing the window ---------- */
  if (api.onCloseRequest) {
    api.onCloseRequest(async () => {
      api.closeAck();
      if ($('#dlg').open) return; // a question is already on screen
      if (!(await leaveGuard())) return; // user chose to stay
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
        if (r.recovered) toast('ไฟล์ข้อมูลหลักเสียหาย โปรแกรมกู้ข้อมูลจากสำเนาล่าสุด (.bak) ให้แล้ว กรุณาตรวจสอบรายการล่าสุด', 'err');
        if (r.recovered) persist();
      } else if (r.corrupt) {
        saveBlocked = true;
        showFatal('ไฟล์ข้อมูลเสียหายและไม่มีสำเนาให้กู้ — โปรแกรมจะยังไม่บันทึกทับ กรุณาไปที่ "ตั้งค่า / สำรองข้อมูล" แล้วกด "กู้คืนจากไฟล์สำรอง" (ไฟล์สำรองรายวันอยู่ในโฟลเดอร์ backups)');
        UI.tab = 'settings';
      } else {
        D = C.createEmptyData();
        persist();
      }
    } catch (err) {
      saveBlocked = true;
      showFatal('เปิดข้อมูลไม่ได้: ' + (err && err.message || err) + ' — โปรแกรมจะยังไม่บันทึกทับ กรุณากู้คืนจากไฟล์สำรองในหน้า "ตั้งค่า / สำรองข้อมูล"');
      UI.tab = 'settings';
    }
    if (!saveBlocked) setSaveState('บันทึกแล้ว', 'ok');
    refreshDatalist();
    render();
  }

  window.__stockApp = { get data() { return D; }, UI }; // for automated UI tests
  init();
})();
