'use strict';
// 主进程桌宠右键自绘菜单定位助手（T-105）。纯函数，可单测。
// 与 src/shared/geometry.js 的既有助手同源，这里只新增 petMenuPlace 并整体透传，
// main.js 直接 require('./geometry') 就能同时用到窗口尺寸 / 工作区 / 夹取 / 值守条与菜单定位。
const shared = require('../shared/geometry');

function overlaps(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

// 输入：
//   anchor   = { x: 桌宠可见右缘, left: 可见左缘, y: 身体 1/4 高度 }（pet.js menuAnchor 口径）
//   size     = 渲染端回报的真实宽高
//   workArea = 目标显示器工作区
//   pet      = 桌宠可见矩形 { x, y, width, height }
// 输出：{ x, y, side }，side 为 'right' | 'left'。
function petMenuPlace({ anchor, size, workArea, pet }) {
  const width = Math.max(1, Math.round(Number(size && size.width) || 0));
  const height = Math.max(1, Math.round(Number(size && size.height) || 0));
  const gap = 6, lift = 24, margin = 8;
  // 优先右侧；右侧放不下翻到左侧；两侧都放不下就贴工作区右缘。
  let side = 'right';
  let x = anchor.x + gap;
  if (x + width > workArea.x + workArea.width) {
    side = 'left';
    x = anchor.left - gap - width;
  }
  if (x < workArea.x) {
    side = 'right';
    x = workArea.x + workArea.width - width;
  }
  // 顶部与 anchor.y - 24 对齐，再上下各留 8px 夹进工作区。
  let y = anchor.y - lift;
  y = Math.max(workArea.y + margin, Math.min(y, workArea.y + workArea.height - height - margin));
  const rect = { x, y, width, height };
  // 结果矩形与桌宠矩形不允许相交：翻边后仍相交时水平推开到最近的非重叠位置。
  if (pet && overlaps(rect, pet)) {
    const pushRight = pet.x + pet.width - rect.x;
    const pushLeft = rect.x + rect.width - pet.x;
    if (pushRight <= pushLeft) rect.x += pushRight + 1;
    else rect.x -= pushLeft + 1;
  }
  return { x: Math.round(rect.x), y: Math.round(rect.y), side };
}

module.exports = { ...shared, petMenuPlace };
