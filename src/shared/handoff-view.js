'use strict';
/**
 * 交接气泡口径（主进程与桌宠渲染共用）。
 *
 * 侧边操作区只在真有可点的按钮时露出：
 *   canCopy         — 复制接手提示词（普通外部交接 / 本机交接）
 *   canMarkReturned — 外包可「已交回」
 *   canOpenPanel    — 有可直接去的项目进度入口
 *   未结束          — 取消 / 收起等进行中操作
 * 纯通知（done 且没有按钮）不露侧边，点气泡本身即可收起。
 */
(function (root) {
  function actionsVisible(view) {
    if (!view) return false;
    return !!view.canCopy || !!view.canMarkReturned || !!view.canOpenPanel || !view.done;
  }
  const api = { actionsVisible };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PetHandoffView = api;
})(typeof globalThis === 'object' ? globalThis : this);
