'use strict';
const { clipboard, contextBridge, ipcRenderer } = require('electron');
const path = require('path');
const { pathToFileURL } = require('node:url');
contextBridge.exposeInMainWorld('pet', {
  assetsDir: path.resolve(__dirname, '..', '..', 'assets').replace(/\\/g, '/'),
  send: (ch, payload) => ipcRenderer.send(ch, payload),
  invoke: (ch, payload) => ipcRenderer.invoke(ch, payload),
  on: (ch, fn) => { const h = (e, p) => fn(p); ipcRenderer.on(ch, h); return () => ipcRenderer.removeListener(ch, h); },
});

const panelUrl = pathToFileURL(path.resolve(__dirname, '..', 'renderer', 'panel.html')).href;
const settingsUrl = pathToFileURL(path.resolve(__dirname, '..', 'renderer', 'settings.html')).href;
// 面板与设置页共用同一套只读项目状态读取器；其他窗口不暴露。
if (process.isMainFrame && (window.location.href === panelUrl || window.location.href === settingsUrl)) {
  const { readProjectStatus } = require('./project-status');
  contextBridge.exposeInMainWorld('projectPanel', {
    read: readProjectStatus,
    copyReference(id) {
      if (typeof id !== 'string' || !/^[TE]-[a-z0-9-]{1,48}$/i.test(id)) return false;
      clipboard.writeText(id);
      return true;
    },
  });
}
