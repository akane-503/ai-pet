'use strict';
(function (root) {
  function windowSize(scale) {
    // 125%/150% 等 DPI 下 DIP×比例会差 0.2~1.3 物理像素，气泡右侧按钮会被窗口边缘裁掉一条。
    // base 向上取 4 的倍数、padding 保持偶数：width/height 在 100%~200% 的常见 DPI 下都落在整数物理像素上。
    const raw = 260 * Math.max(0.5, Math.min(2.4, Number(scale) || 1));
    const base = Math.ceil(raw / 4) * 4;
    const padding = Math.ceil(Math.max(12, base * 0.04) / 2) * 2;
    return { base, padding, width: base + padding * 2, height: base + padding * 2 };
  }
  function clampPosition(rect, area) {
    return {
      x: Math.max(area.x, Math.min(rect.x, area.x + Math.max(0, area.width - rect.width))),
      y: Math.max(area.y, Math.min(rect.y, area.y + Math.max(0, area.height - rect.height))),
    };
  }
  function coversMonitor(rect, monitor) {
    return !!rect && rect.left <= monitor.left + 1 && rect.top <= monitor.top + 1
      && rect.right >= monitor.right - 1 && rect.bottom >= monitor.bottom - 1;
  }
  // 角色值守条自动选边：桌宠在屏幕左半 → 条在右，右半 → 条在左。
  function charRailSide(pet, area) {
    return pet.x + pet.width / 2 <= area.x + area.width / 2 ? 'right' : 'left';
  }
  // 条紧贴角色可见框：横向留 gap，纵向对齐脚底（最多向上留 lift 2px），越界时贴工作区边并夹紧。
  function charRailPlace(pet, area, size, gap = 8, lift = 2) {
    const width = Math.max(1, Math.round(size.width));
    const height = Math.max(1, Math.round(size.height));
    const side = charRailSide(pet, area);
    const rawX = side === 'right' ? pet.x + pet.width + gap : pet.x - width - gap;
    const rawY = pet.y + pet.height - height - Math.max(0, lift);
    return {
      side,
      width,
      height,
      x: Math.round(Math.max(area.x, Math.min(rawX, area.x + Math.max(0, area.width - width)))),
      y: Math.round(Math.max(area.y, Math.min(rawY, area.y + Math.max(0, area.height - height)))),
    };
  }
  function workArea(display, taskbars) {
    const b = display.bounds, area = { ...display.workArea };
    // Native probing unavailable: retain Electron's safe fallback, including other app bars.
    if (!Array.isArray(taskbars)) return area;
    let right = area.x + area.width, bottom = area.y + area.height;
    for (const bar of taskbars) {
      if (bar.displayId !== display.id) continue;
      const r = bar.rect;
      const visibleWidth = Math.max(0, Math.min(r.right, b.x + b.width) - Math.max(r.left, b.x));
      const visibleHeight = Math.max(0, Math.min(r.bottom, b.y + b.height) - Math.max(r.top, b.y));
      const hidden = !bar.visible || bar.autoHide || bar.occludedByFullscreen || (bar.edge === 'left' || bar.edge === 'right' ? visibleWidth : visibleHeight) <= 3;
      if (!hidden) {
        if (bar.edge === 'left') area.x = Math.max(area.x, r.right);
        if (bar.edge === 'right') right = Math.min(right, r.left);
        if (bar.edge === 'top') area.y = Math.max(area.y, r.bottom);
        if (bar.edge === 'bottom') bottom = Math.min(bottom, r.top);
        continue;
      }
      if (bar.edge === 'left') area.x = b.x;
      if (bar.edge === 'right') right = b.x + b.width;
      if (bar.edge === 'top') area.y = b.y;
      if (bar.edge === 'bottom') bottom = b.y + b.height;
    }
    area.width = right - area.x; area.height = bottom - area.y;
    return area;
  }
  const geometry = { windowSize, clampPosition, coversMonitor, workArea, charRailSide, charRailPlace };
  if (typeof module === 'object' && module.exports) module.exports = geometry;
  else root.PetGeometry = geometry;
})(typeof globalThis === 'object' ? globalThis : this);
