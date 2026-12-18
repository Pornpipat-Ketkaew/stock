'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const { createStorage } = require('./storage');
const C = require('../core/core.js');

let win = null;
let storage = null;

// One running copy only: two windows writing the same file would lose data.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(start);
}

function start() {
  storage = createStorage({ userDataDir: app.getPath('userData'), documentsDir: app.getPath('documents') });
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1280, height: 860, minWidth: 900, minHeight: 600,
    title: 'stock', show: false, backgroundColor: '#f5f6f8',
    icon: path.join(__dirname, '..', 'renderer', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false
    }
  });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  // Ctrl + / Ctrl - zoom for users who need bigger text
  win.webContents.on('before-input-event', (e, input) => {
    if (!input.control || input.type !== 'keyDown') return;
    const wc = win.webContents;
    if (input.key === '=' || input.key === '+') { wc.setZoomLevel(Math.min(wc.getZoomLevel() + 0.5, 4)); e.preventDefault(); }
    if (input.key === '-') { wc.setZoomLevel(Math.max(wc.getZoomLevel() - 0.5, -2)); e.preventDefault(); }
    if (input.key === '0') { wc.setZoomLevel(0); e.preventDefault(); }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Let the renderer finish saving / ask about unsaved edits before closing.
  let allowClose = false;
  let closeTimer = null;
  win.on('close', (e) => {
    if (allowClose) return;
    e.preventDefault();
    win.webContents.send('app:close-request');
    clearTimeout(closeTimer);
    // safety net: if the page does not answer (crashed/hung), close anyway
    closeTimer = setTimeout(() => { allowClose = true; if (win) win.close(); }, 5000);
  });
  ipcMain.removeAllListeners('app:close-ok');
  ipcMain.on('app:close-ok', () => { clearTimeout(closeTimer); allowClose = true; if (win) win.close(); });
  ipcMain.removeAllListeners('app:close-ack');
  ipcMain.on('app:close-ack', () => clearTimeout(closeTimer)); // page is alive and handling it
  win.on('closed', () => { win = null; });
}

app.on('window-all-closed', () => app.quit());

/* ---------- helpers ---------- */
function fileStamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function safeFileName(s) {
  return String(s).replace(/[\\/:*?"<>|]/g, '-').trim() || 'file';
}

async function writeWorkbook(wb, file) {
  try {
    await wb.xlsx.writeFile(file);
    return file;
  } catch (e) {
    // Usually: the same file is still open in Excel (locked). Write a new name instead.
    if (e && (e.code === 'EBUSY' || e.code === 'EPERM')) {
      const alt = file.replace(/\.xlsx$/i, '') + '-' + fileStamp() + '.xlsx';
      await wb.xlsx.writeFile(alt);
      return alt;
    }
    throw e;
  }
}

async function openFile(file) {
  const err = await shell.openPath(file);
  if (err) return { ok: false, error: 'เปิดไฟล์ไม่ได้: ' + err + ' (เครื่องนี้อาจยังไม่ได้ติดตั้ง Microsoft Excel)', path: file };
  return { ok: true, path: file };
}

function dataFromRenderer(raw) {
  return C.migrate(raw); // validates shape before building files
}

/* ---------- IPC ---------- */
ipcMain.handle('data:load', () => storage.load());

ipcMain.handle('data:save', (e, text) => {
  try {
    if (typeof text !== 'string' || text.length > 200 * 1024 * 1024) throw new Error('ข้อมูลไม่ถูกต้อง');
    return { ok: true, file: storage.save(text) };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});

ipcMain.handle('data:info', () => ({
  dataFile: storage.dataFile(), dataDir: storage.dataDir(), backupDir: storage.backupDir(),
  version: app.getVersion()
}));

ipcMain.handle('data:openFolder', async () => {
  const err = await shell.openPath(storage.dataDir());
  return { ok: !err, error: err };
});

ipcMain.handle('data:changeFolder', async (e, currentText) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'เลือกโฟลเดอร์เก็บข้อมูล', properties: ['openDirectory', 'createDirectory']
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  const dir = r.filePaths[0];
  const target = path.join(dir, storage.DATA_NAME);
  if (path.resolve(target) === path.resolve(storage.dataFile())) return { ok: true, dir, text: null };
  if (fs.existsSync(target)) {
    const ans = await dialog.showMessageBox(win, {
      type: 'question', title: 'พบข้อมูลในโฟลเดอร์นี้',
      message: 'โฟลเดอร์นี้มีไฟล์ข้อมูลสต็อกอยู่แล้ว ต้องการทำอย่างไร?',
      buttons: ['ใช้ข้อมูลที่อยู่ในโฟลเดอร์ใหม่', 'เอาข้อมูลปัจจุบันไปทับ', 'ยกเลิก'],
      defaultId: 0, cancelId: 2, noLink: true
    });
    if (ans.response === 2) return { ok: false, canceled: true };
    if (ans.response === 0) {
      let text;
      try {
        text = fs.readFileSync(target, 'utf8');
        C.migrate(JSON.parse(text));
      } catch (err) {
        return { ok: false, error: 'ไฟล์ข้อมูลในโฟลเดอร์นั้นเสียหาย ใช้ไม่ได้' };
      }
      storage.setDataDir(dir);
      return { ok: true, dir, text };
    }
    fs.copyFileSync(target, target + '.before-overwrite-' + Date.now());
  }
  storage.setDataDir(dir);
  storage.save(currentText);
  return { ok: true, dir, text: null };
});

ipcMain.handle('data:backup', async (e, text) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'สำรองข้อมูล', defaultPath: path.join(app.getPath('documents'), 'stock-backup-' + storage.stamp() + '.json'),
    filters: [{ name: 'ไฟล์สำรองข้อมูล', extensions: ['json'] }]
  });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };
  JSON.parse(text);
  storage.atomicWrite(r.filePath, text);
  return { ok: true, path: r.filePath };
});

ipcMain.handle('data:pickRestore', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'เลือกไฟล์สำรองข้อมูล', properties: ['openFile'],
    filters: [{ name: 'ไฟล์สำรองข้อมูล', extensions: ['json', 'bak'] }]
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  try {
    const text = fs.readFileSync(r.filePaths[0], 'utf8');
    if (text.length > 200 * 1024 * 1024) throw new Error('big');
    return { ok: true, text, path: r.filePaths[0] };
  } catch (err) {
    return { ok: false, error: 'อ่านไฟล์ไม่ได้' };
  }
});

ipcMain.handle('data:safetyCopy', (e, label) => ({ ok: true, path: storage.safetyCopy(safeFileName(label || 'safety')) }));

ipcMain.handle('excel:ledger', async (e, raw, beYear) => {
  try {
    const data = dataFromRenderer(raw);
    const wb = require('./excel').buildLedgerWorkbook(data, { beYear });
    const file = await writeWorkbook(wb, path.join(storage.exportDir(), 'สต็อก-' + storage.stamp() + '.xlsx'));
    return await openFile(file);
  } catch (err) {
    return { ok: false, error: 'สร้างไฟล์ Excel ไม่ได้: ' + (err && err.message || err) };
  }
});

ipcMain.handle('excel:order', async (e, rawOrder) => {
  try {
    const order = {
      no: String(rawOrder.no || ''), date: String(rawOrder.date || ''), orderedBy: String(rawOrder.orderedBy || ''),
      lines: Array.isArray(rawOrder.lines) ? rawOrder.lines.slice(0, C.ORDER_ROWS).map(l => ({
        code: C.normalizeCode(l && l.code), qty: l && Number.isInteger(l.qty) ? l.qty : null
      })) : []
    };
    const wb = require('./excel').buildOrderWorkbook(order);
    const file = await writeWorkbook(wb, path.join(storage.exportDir(), 'ใบสั่งผลิต-' + safeFileName(order.no) + '.xlsx'));
    return await openFile(file);
  } catch (err) {
    return { ok: false, error: 'สร้างไฟล์ Excel ไม่ได้: ' + (err && err.message || err) };
  }
});

ipcMain.handle('print', (e) => new Promise(resolve => {
  e.sender.print({ silent: false, printBackground: true }, (ok, reason) => resolve({ ok, reason }));
}));
