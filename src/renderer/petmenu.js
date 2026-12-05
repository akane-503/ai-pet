'use strict';
(() => {
  const menu = document.getElementById('menu');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let items = []; // 全部 menuitem 按钮（按 DOM 顺序；折叠子菜单里的行不算可聚焦）
  // tokens.css 的默认色（与 pet.js applyColors 的兜底同源）：--line/--text/--hint 缺省值。
  const TOKEN_DEFAULTS = ['#203170', '#536ba9', '#9fb0d9'];
  const isHex = (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

  // 窗口复用：每次打开都要重写一遍 --line/--text/--hint（角色可能变了）。
  // 模型缺失或不是 3 个合法色值时退回 tokens 默认值，不抛错。
  function applyModelColors(model) {
    const colors = Array.isArray(model && model.colors) && model.colors.length === 3 && model.colors.every(isHex)
      ? model.colors : TOKEN_DEFAULTS;
    const st = document.documentElement.style;
    st.setProperty('--line', colors[0]);
    st.setProperty('--text', colors[1]);
    st.setProperty('--hint', colors[2]);
  }

  function reportSize() {
    // 渲染完把真实宽高报给主进程定位；夹最小 200×0（避免空窗）。
    const width = Math.max(200, Number(menu.scrollWidth) || 200);
    const height = Math.max(0, Number(menu.scrollHeight) || 0);
    window.petMenu.resize({ width, height });
  }

  function rowHtml(item) {
    const children = Array.isArray(item.children) && item.children.length ? item.children : null;
    const icon = esc(item.icon || '');
    const label = esc(item.label || '');
    const chevron = children ? '<span class="chevron">▸</span>' : '';
    const disabled = item.enabled === false ? ' disabled aria-disabled="true"' : '';
    const danger = item.danger ? ' danger' : '';
    let html = `<button type="button" class="item${danger}" role="menuitem" data-id="${esc(item.id || '')}"${disabled}>`;
    html += `<span class="icon">${icon}</span><span class="label">${label}</span>${chevron}</button>`;
    if (children) {
      html += `<div class="submenu" role="group" data-sub="${esc(item.id || '')}" hidden>`;
      for (const child of children) html += rowHtml(child);
      html += '</div>';
    }
    return html;
  }

  function render(model) {
    applyModelColors(model);
    const groups = (model && model.groups) || [];
    const parts = [];
    groups.forEach((group, gi) => {
      if (gi) parts.push('<div class="sep" role="separator"></div>');
      parts.push('<div class="group" role="group">');
      for (const item of group.items || []) parts.push(rowHtml(item));
      parts.push('</div>');
    });
    menu.innerHTML = parts.join('');
    items = Array.from(menu.querySelectorAll('button'));
    const first = focusable()[0];
    if (first) first.focus();
    reportSize();
  }

  function focusable() {
    return items.filter((b) => {
      if (b.disabled) return false;
      const sub = b.closest('.submenu');
      return !sub || !sub.hidden;
    });
  }

  function submenuOf(btn) {
    const id = btn && btn.dataset ? btn.dataset.id : '';
    return id ? menu.querySelector('.submenu[data-sub="' + id + '"]') : null;
  }
  function parentOf(sub) {
    const id = sub && sub.dataset ? sub.dataset.sub : '';
    return id ? menu.querySelector('button[data-id="' + id + '"]') : null;
  }

  function toggleSubmenu(btn, sub) {
    sub.hidden = !sub.hidden;
    const chev = btn.querySelector('.chevron');
    if (chev) chev.textContent = sub.hidden ? '▸' : '▾';
    reportSize(); // 展开/收起后高度变化，重新回报真实尺寸让主进程重排窗口
  }

  function runId(id) { window.petMenu.run(id); }

  menu.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!btn || btn.disabled) return;
    const sub = submenuOf(btn);
    if (sub) { toggleSubmenu(btn, sub); return; }
    runId(btn.dataset.id);
  });

  window.addEventListener('keydown', (e) => {
    const list = focusable();
    if (e.key === 'Escape') { e.preventDefault(); window.petMenu.close(); return; }
    if (!list.length) return;
    const cur = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      const next = list[(cur + dir + list.length) % list.length];
      if (next) next.focus();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const btn = document.activeElement && document.activeElement.tagName === 'BUTTON' ? document.activeElement : null;
      if (!btn || btn.disabled) return;
      const sub = submenuOf(btn);
      if (sub) toggleSubmenu(btn, sub); else runId(btn.dataset.id);
      return;
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const btn = document.activeElement;
      const sub = btn && btn.closest ? btn.closest('.submenu') : null;
      if (!sub) return;
      sub.hidden = true;
      const parent = parentOf(sub);
      if (parent) { const chev = parent.querySelector('.chevron'); if (chev) chev.textContent = '▸'; parent.focus(); }
      return;
    }
  });

  window.petMenu.onModel(render);
})();
