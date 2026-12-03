'use strict';
/*
 * 桌宠呼吸节奏决策（T-056 返工 v2）：按本机供电/负载在 off / smooth / eco 之间选择。
 *
 * 纯函数、无副作用：主进程提供 onBattery/loadPercent，渲染层提供可见性、idle、
 * char-swap 与系统减动效。CJS 与浏览器双导出——node 测试用 require，桌宠页面用
 * <script> 挂到 window.BreathMode（pet.html 不在本任务写集，pet.js 动态加载）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BreathMode = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MODES = Object.freeze(['off', 'smooth', 'eco']);
  // 本机负载达到该百分比就退回省电节奏（T-060：60 → 75，编译/多 Agent 的短时负载不再压掉呼吸）。
  const LOAD_LIMIT = 75;

  /**
   * @param {{ hidden?: boolean, idle?: boolean, swapping?: boolean, reducedMotion?: boolean,
   *   onBattery?: boolean|null, loadPercent?: number|null }} [input]
   * @returns {'off'|'smooth'|'eco'}
   */
  function breathMode(input) {
    const source = input && typeof input === 'object' ? input : {};
    if (source.hidden || !source.idle || source.swapping || source.reducedMotion) return 'off';
    if (source.onBattery === true) return 'eco';
    const load = Number.isFinite(source.loadPercent) ? source.loadPercent : null;
    if (load !== null && load >= LOAD_LIMIT) return 'eco';
    // onBattery === false 是明确的交流电；null（取不到供电状态）按轻负载处理，
    // 只有明确在电池上才省电，避免桌面机/API 暂不可用时呼吸直接消失。
    return 'smooth';
  }

  return { breathMode, MODES, LOAD_LIMIT };
});
