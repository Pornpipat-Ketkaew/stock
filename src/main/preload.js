'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  load: () => ipcRenderer.invoke('data:load'),
  save: (text) => ipcRenderer.invoke('data:save', text),
  info: () => ipcRenderer.invoke('data:info'),
  openFolder: () => ipcRenderer.invoke('data:openFolder'),
  changeFolder: (text) => ipcRenderer.invoke('data:changeFolder', text),
  backup: (text) => ipcRenderer.invoke('data:backup', text),
  pickRestore: () => ipcRenderer.invoke('data:pickRestore'),
  safetyCopy: (label) => ipcRenderer.invoke('data:safetyCopy', label),
  excelLedger: (data, beYear) => ipcRenderer.invoke('excel:ledger', data, beYear),
  excelOrder: (order) => ipcRenderer.invoke('excel:order', order),
  print: () => ipcRenderer.invoke('print'),
  onCloseRequest: (cb) => ipcRenderer.on('app:close-request', () => cb()),
  closeOk: () => ipcRenderer.send('app:close-ok'),
  closeAck: () => ipcRenderer.send('app:close-ack')
});
