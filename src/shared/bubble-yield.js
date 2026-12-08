'use strict';
/*
 * 主气泡让位状态机（T-073）。
 *
 * ziagent 值守条的小气泡/悬停卡和桌宠主气泡共用屏幕空间：
 *   - 任意小气泡/悬停卡出现 → 主气泡让位；
 *   - 悬停卡/工单卡出现 → 值守条自己的事件气泡也排队，等卡片收起再补显；
 *   - 卡片收起 → 先出排队事件，再恢复卡片出现前的主气泡模式。
 *
 * 纯函数、不依赖 DOM/Electron；主进程与两个渲染层共用同一套判定。
 */
(function (root) {
  const MAIN_BUBBLE_MODES = ['info', 'random', 'status', 'notice', 'usage-rate', 'handoff'];

  function overlayState(input) {
    const source = input && typeof input === 'object' ? input : {};
    const tip = !!source.tip;
    const list = !!source.list;
    const event = !!source.event;
    const cards = tip || list;
    const kinds = [];
    if (tip) kinds.push('tip');
    if (list) kinds.push('list');
    if (event) kinds.push('event');
    return { open: cards || event, cards, event, tip, list, kinds };
  }

  function sameOverlay(a, b) {
    const left = overlayState(a);
    const right = overlayState(b);
    return left.open === right.open && left.cards === right.cards && left.event === right.event;
  }

  /**
   * 事件气泡排队。front=true 用于把正在显示的气泡插回队首；
   * 有 id 的通知按 id 去重，避免轮询/重发把同一条事件弹两遍。
   */
  function enqueueNotice(queue, notice, front = false) {
    const list = Array.isArray(queue) ? queue : [];
    if (!notice) return list;
    if (notice.id && list.some((item) => item && item.id === notice.id)) return list;
    if (front) list.unshift(notice);
    else list.push(notice);
    return list;
  }

  /**
   * 卡片收起后的恢复计划：
   *   排队的未读事件 > 交接/通知 > 卡片出现前的原模式。
   * 没有排队事件、也没有原模式时返回 none，不凭空新弹一条主气泡。
   */
  function restorePlan(options = {}) {
    const queue = Array.isArray(options.queue) ? options.queue : [];
    if (options.bubbleOn === false) return { kind: 'none' };
    if (queue.length) return { kind: 'notice', notice: queue[0] };
    const before = options.overlay && typeof options.overlay === 'object' ? options.overlay : null;
    if (!before) return { kind: 'none' };
    if (!MAIN_BUBBLE_MODES.includes(before.mode)) return { kind: 'none' };
    if (before.mode === 'usage-rate') {
      return options.rateValid ? { kind: 'usage-rate' } : { kind: 'none' };
    }
    if (before.mode === 'handoff' && before.handoff) return { kind: 'handoff', handoff: before.handoff };
    if (before.mode === 'notice' && before.notice) return { kind: 'notice', notice: before.notice };
    return { kind: 'info', page: Number.isFinite(before.page) ? before.page : 0 };
  }

  const bubbleYield = {
    MAIN_BUBBLE_MODES,
    overlayState,
    sameOverlay,
    enqueueNotice,
    restorePlan,
  };
  if (typeof module === 'object' && module.exports) module.exports = bubbleYield;
  else root.BubbleYield = bubbleYield;
})(typeof globalThis === 'object' ? globalThis : this);
