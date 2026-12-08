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

// 面板与 Agent 架构窗口共用同一套只读项目状态读取器；其他窗口不暴露。
// 页面地址可能带 hash/查询，用前缀匹配而不是全等。
const isAppPage = (file) => process.isMainFrame
  && window.location.href.startsWith(pathToFileURL(path.resolve(__dirname, '..', 'renderer', file)).href);
if (isAppPage('panel.html') || isAppPage('agentmap.html')) {
  contextBridge.exposeInMainWorld('projectPanel', {
    read: (directory, options) => ipcRenderer.invoke('project:read', directory, options),
    candidates: () => ipcRenderer.invoke('project:candidates'),
    copyReference(id) {
      if (typeof id !== 'string' || !/^[TE]-[a-z0-9-]{1,48}$/i.test(id)) return false;
      clipboard.writeText(id);
      return true;
    },
  });
}

// 团队驾驶舱：面板首屏读雷达、写本地验收台账、打开日志/工作树。
// 台账写入必须走主进程 IPC；渲染端不碰文件系统。
if (isAppPage('panel.html')) {
  contextBridge.exposeInMainWorld('cockpit', {
    read: (directory) => ipcRenderer.invoke('cockpit:read', directory),
    ack: (payload) => ipcRenderer.invoke('cockpit:ack', payload && typeof payload === 'object' ? payload : {}),
    open: (payload) => ipcRenderer.invoke('cockpit:open', payload && typeof payload === 'object' ? payload : {}),
    openAcceptanceDeliverable: (payload) => ipcRenderer.invoke('cockpit:deliverable', payload && typeof payload === 'object' ? payload : {}),
  });
}

// 桌宠右键自绘菜单专用桥：只有 petmenu.html 页面暴露，其他页面不暴露（沿用 isAppPage 前缀判断）。
if (isAppPage('petmenu.html')) {
  contextBridge.exposeInMainWorld('petMenu', {
    onModel: (fn) => {
      const handler = (_event, payload) => { if (typeof fn === 'function') fn(payload); };
      ipcRenderer.on('petmenu:model', handler);
      return () => ipcRenderer.removeListener('petmenu:model', handler);
    },
    run: (id) => { if (typeof id === 'string' && id) ipcRenderer.send('petmenu:run', id); },
    close: () => ipcRenderer.send('petmenu:close'),
    resize: (size) => ipcRenderer.send('petmenu:resize', {
      width: Math.max(1, Math.round(Number(size && size.width) || 0)),
      height: Math.max(1, Math.round(Number(size && size.height) || 0)),
    }),
  });
}

// 在线更新：只有设置页「关于」需要；主进程还会校验发送方，这里只缩窄暴露面。
if (isAppPage('settings.html')) {
  contextBridge.exposeInMainWorld('updates', {
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    onState: (fn) => {
      const handler = (_event, payload) => { if (typeof fn === 'function') fn(payload); };
      ipcRenderer.on('update:state', handler);
      return () => ipcRenderer.removeListener('update:state', handler);
    },
  });
}

// 角色值守条专用桥：charrail.html 只由值守条窗口加载，所以无条件暴露。
// 通道名在这里翻译成真实的 IPC 频道——渲染端只写 'data'，避免它去猜主进程前缀。
const charRailOn = (ch, fn) => {
  const handler = (_event, payload) => { if (typeof fn === 'function') fn(payload); };
  ipcRenderer.on(ch, handler);
  return () => ipcRenderer.removeListener(ch, handler);
};
contextBridge.exposeInMainWorld('charRail', {
  ready: () => ipcRenderer.send('charrail:ready'),
  resize: (size) => ipcRenderer.send('charrail:resize', {
    width: Math.max(1, Math.round(Number(size && size.width) || 0)),
    height: Math.max(1, Math.round(Number(size && size.height) || 0)),
  }),
  ignoreMouse: (ignore) => ipcRenderer.send('charrail:ignore', !!ignore),
  overlay: (state) => ipcRenderer.send('charrail:overlay', {
    tip: !!(state && state.tip), list: !!(state && state.list), event: !!(state && state.event),
  }),
  summon: () => ipcRenderer.send('charrail:summon'),
  leave: () => ipcRenderer.send('charrail:leave'),
  pin: () => ipcRenderer.send('charrail:pin'),
  unpin: () => ipcRenderer.send('charrail:unpin'),
  focus: (target) => ipcRenderer.send('charrail:focus', target && typeof target === 'object' ? target : null),
  preview: (target) => ipcRenderer.send('charrail:preview', target && typeof target === 'object' ? target : null),
  open: (target) => ipcRenderer.send('charrail:open', target && typeof target === 'object' ? target : null),
  on: (ch, fn) => (['data', 'shown', 'closing', 'active'].includes(ch) ? charRailOn('charrail:' + ch, fn) : () => {}),
});
