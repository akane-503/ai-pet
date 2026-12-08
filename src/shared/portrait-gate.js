'use strict';

// 本机「在用模型」达到 HARNESS_AT 个时，桌宠主立绘改用 harness 立绘（工具自身角色图）；
// 计数算不出来（不是数组）就保持按模型立绘，绝不误判成 harness。
const HARNESS_AT = 3;

/**
 * @param {Array<string|null|undefined>} models 每个在用工具当前读到的模型 id；读不到模型的工具传空值，不计入。
 * @returns {boolean} true = 走 harness 立绘
 */
function useHarnessPortrait(models) {
  if (!Array.isArray(models)) return false;
  const ids = new Set();
  for (const model of models) {
    // 同一个模型可能被两个工具报成不同大小写，按去空格 + 小写后的 id 去重。
    const id = typeof model === 'string' ? model.trim().toLowerCase() : '';
    if (id) ids.add(id);
  }
  return ids.size >= HARNESS_AT;
}

module.exports = { HARNESS_AT, useHarnessPortrait };
