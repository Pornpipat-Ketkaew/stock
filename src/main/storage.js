'use strict';
/*
 * storage.js — data file handling for the main process.
 * - Data lives in <Documents>\stock\stock-data.json (folder can be changed).
 * - Every save is atomic (write temp file + fsync + rename) and keeps the
 *   previous version as stock-data.json.bak.
 * - Once per day the previous file is also copied to backups\ (last 60 kept).
 */
const fs = require('fs');
const path = require('path');

const DATA_NAME = 'stock-data.json';
const KEEP_DAILY = 60;

function createStorage({ userDataDir, documentsDir }) {
  const configFile = path.join(userDataDir, 'config.json');

  function readConfig() {
    try { return JSON.parse(fs.readFileSync(configFile, 'utf8')) || {}; } catch (e) { return {}; }
  }

  function writeConfig(cfg) {
    fs.mkdirSync(userDataDir, { recursive: true });
    atomicWrite(configFile, JSON.stringify(cfg, null, 2));
  }

  function defaultDir() { return path.join(documentsDir, 'stock'); }

  function dataDir() {
    const cfg = readConfig();
    const d = cfg.dataDir && fs.existsSync(cfg.dataDir) ? cfg.dataDir : defaultDir();
    fs.mkdirSync(d, { recursive: true });
    return d;
  }

  const dataFile = () => path.join(dataDir(), DATA_NAME);
  const backupDir = () => path.join(dataDir(), 'backups');
  const exportDir = () => {
    const d = path.join(dataDir(), 'exports');
    fs.mkdirSync(d, { recursive: true });
    return d;
  };

  function atomicWrite(file, text) {
    const tmp = file + '.tmp';
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, text);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  }

  function stamp(d) {
    const p = n => String(n).padStart(2, '0');
    const t = d || new Date();
    return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate());
  }

  function dailyBackup(file) {
    if (!fs.existsSync(file)) return;
    const dir = backupDir();
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'stock-data-' + stamp() + '.json');
    if (!fs.existsSync(target)) fs.copyFileSync(file, target);
    const files = fs.readdirSync(dir).filter(f => /^stock-data-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - KEEP_DAILY))) {
      try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* ignore */ }
    }
  }

  function tryRead(file) {
    try {
      const text = fs.readFileSync(file, 'utf8');
      JSON.parse(text);
      return text;
    } catch (e) {
      return null;
    }
  }

  /** Returns {text|null, file, recovered:boolean, corrupt:boolean} */
  function load() {
    const file = dataFile();
    if (!fs.existsSync(file)) {
      const bak = tryRead(file + '.bak');
      return { text: bak, file, recovered: !!bak, corrupt: false };
    }
    const text = tryRead(file);
    if (text !== null) return { text, file, recovered: false, corrupt: false };
    // main file is damaged: keep a copy for inspection, fall back to .bak
    try { fs.copyFileSync(file, file + '.damaged-' + Date.now()); } catch (e) { /* ignore */ }
    const bak = tryRead(file + '.bak');
    return { text: bak, file, recovered: !!bak, corrupt: true };
  }

  function save(text) {
    JSON.parse(text); // never write something that is not valid JSON
    const file = dataFile();
    if (fs.existsSync(file)) {
      dailyBackup(file);
      fs.copyFileSync(file, file + '.bak');
    }
    atomicWrite(file, text);
    return file;
  }

  /** Copy of the current file before a risky operation (restore, folder change). */
  function safetyCopy(label) {
    const file = dataFile();
    if (!fs.existsSync(file)) return null;
    const dir = backupDir();
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, label + '-' + Date.now() + '.json');
    fs.copyFileSync(file, target);
    return target;
  }

  function setDataDir(dir) {
    const cfg = readConfig();
    cfg.dataDir = dir;
    writeConfig(cfg);
  }

  return {
    DATA_NAME, readConfig, writeConfig, dataDir, dataFile, backupDir, exportDir,
    load, save, safetyCopy, setDataDir, atomicWrite, stamp, defaultDir
  };
}

module.exports = { createStorage };
