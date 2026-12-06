'use strict';
/*
 * T-130 全局自绘提示：运行时接管原生 title。
 *
 * 目标：不改任何调用点（静态 HTML 的 title 与 JS 动态 `.title =` 都覆盖），
 * 把原生系统提示换成统一样式的自绘卡片（样式见 tooltip.css）。
 *
 * 做法：
 *   1. 捕获阶段委托 pointerover / focusin，命中最近的有 title 的祖先时，
 *      把 title 文本暂存进 WeakMap 并立刻 removeAttribute('title')，
 *      抢在原生提示弹出之前把 title 摘掉；
 *   2. DELAY_MS（300ms）后显示自绘提示；期间没有任何逐帧工作；
 *   3. pointerout / focusout / 点击 / 滚动 / resize / Escape / 窗口失焦：收起并恢复原 title；
 *   4. 同一时间只有一个提示；在元素之间快速移动时先收起再重新计时，不会叠影；
 *   5. 触屏（pointerType === 'touch'）不接管。
 *
 * 位置：目标元素上方 6px 居中，水平夹在视口 6px 以内；上方空间不足时翻到下方。
 * 几何只读两次（目标一次、提示自身一次），不做逐帧布局。
 */
(function () {
  const DELAY_MS = 300; // 悬停 / 聚焦后多久弹出
  const GAP = 6;        // 提示与目标元素的间距
  const EDGE = 6;       // 提示与视口边缘的最小间距

  /** el -> 被摘掉的原 title 文本 */
  const taken = new WeakMap();
  /** 当前唯一的提示状态：{ el, text, timer } */
  let active = null;
  /** 单例提示节点（懒创建） */
  let tip = null;

  function ensureTip() {
    if (tip) return tip;
    tip = document.createElement('div');
    tip.className = 'aipet-tip';
    tip.setAttribute('role', 'tooltip');
    tip.setAttribute('aria-hidden', 'true');
    (document.body || document.documentElement).appendChild(tip);
    return tip;
  }

  /** 多行 title：按 \n 拆行，丢掉空行，保留行内原文。 */
  function toLines(text) {
    return String(text)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
  }

  /** 把摘掉的 title 还回去；脚本期间又写过 title 的元素不覆盖。 */
  function restore(el) {
    if (!el || !taken.has(el)) return;
    const text = taken.get(el);
    taken.delete(el);
    if (!el.hasAttribute('title')) el.setAttribute('title', text);
  }

  function hide() {
    if (!active) return;
    const current = active;
    active = null;
    if (current.timer) clearTimeout(current.timer);
    restore(current.el);
    if (tip) tip.removeAttribute('data-show');
  }

  function show(el, text) {
    const node = ensureTip();
    node.textContent = toLines(text).join('\n');
    const target = el.getBoundingClientRect();
    const width = node.offsetWidth;
    const height = node.offsetHeight;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    // 水平：居中后夹进视口，左右各留 EDGE。
    let left = target.left + target.width / 2 - width / 2;
    left = Math.max(EDGE, Math.min(left, viewportWidth - width - EDGE));
    // 垂直：默认在上方；上方放不下就翻到下方；最后再整体夹进视口。
    let top = target.top - height - GAP;
    if (top < EDGE) top = target.bottom + GAP;
    top = Math.max(EDGE, Math.min(top, viewportHeight - height - EDGE));
    node.style.left = Math.round(left) + 'px';
    node.style.top = Math.round(top) + 'px';
    // 读 offsetWidth 已经冲过一次样式；这里再显式冲一次，保证淡入过渡真的起播。
    void node.offsetWidth;
    node.setAttribute('data-show', '1');
  }

  function arm(el, text) {
    hide(); // 先收起上一个（并恢复它的 title），同一时间只留一个提示
    taken.set(el, text);
    el.removeAttribute('title'); // 抢在原生提示弹出前摘掉
    active = { el, text, timer: null };
    active.timer = setTimeout(function () {
      if (!active || active.el !== el) return;
      active.timer = null;
      if (!el.isConnected) { hide(); return; }
      show(el, text);
    }, DELAY_MS);
  }

  function titledFrom(target) {
    if (!target || typeof target.closest !== 'function') return null;
    return target.closest('[title]');
  }

  function onEnter(event) {
    if (event.pointerType === 'touch') return; // 触屏不接管
    if (active && !active.el.isConnected) hide(); // 目标被重渲染掉了
    const el = titledFrom(event.target);
    if (!el) return; // 没有 title：什么都不做（可能只是移动到上一个提示元素的子节点上）
    if (active && active.el === el) return;
    const text = el.getAttribute('title');
    if (text == null || text.trim() === '') return; // 空 title 不接管
    arm(el, text);
  }

  function onLeave(event) {
    if (!active) return;
    if (!active.el.contains(event.target)) return; // 不是当前提示元素发出的离开事件
    const next = event.relatedTarget;
    if (next && active.el.contains(next)) return; // 仍在同一元素内部移动
    hide();
  }

  document.addEventListener('pointerover', onEnter, true);
  document.addEventListener('pointerout', onLeave, true);
  document.addEventListener('focusin', onEnter, true);
  document.addEventListener('focusout', onLeave, true);
  document.addEventListener('click', hide, true);
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape') hide();
  }, true);
  // scroll 不冒泡，但捕获阶段能收到内层滚动容器的事件。
  document.addEventListener('scroll', hide, { capture: true, passive: true });
  window.addEventListener('resize', hide);
  window.addEventListener('blur', hide);
})();
