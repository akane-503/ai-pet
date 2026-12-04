'use strict';
/*
 * T-067 立绘分档解析器 + 产物完整性测试（node:test，纯 node，不依赖 Electron / Python）。
 *
 * 运行：node --test scripts/test-portrait-tier.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  TIERS,
  tierDir,
  pickTier,
  portraitTierUrl
} = require('../src/shared/portrait-tier.js');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'assets', 'characters');
const TIER_DIR = path.join(SRC_DIR, 'tiers');

/* ------------------------------------------------------------------ *
 * A. 解析器分支（纯字符串，不碰磁盘）
 * ------------------------------------------------------------------ */

test('导出 TIERS = [128, 256, 512] 且 tierDir 指向 assets/characters/tiers', () => {
  assert.deepEqual([...TIERS], [128, 256, 512]);
  assert.equal(tierDir(), 'assets/characters/tiers');
  assert.ok(Object.isFrozen(TIERS));
});

test('need ≤ 128 → 128 档', () => {
  const file = 'D:/app/assets/characters/zcode.png';
  assert.equal(portraitTierUrl({ file, displayPx: 1 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 44 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 128 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  // 桌宠 200×240：长边 240 仍然落在 256 档，取 256（这里只验证 ≤128 的边界）
  assert.equal(portraitTierUrl({ file, displayPx: 100 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
});

test('need 129–256 → 256 档', () => {
  const file = 'D:/app/assets/characters/claude.png';
  assert.equal(portraitTierUrl({ file, displayPx: 129 }), 'D:/app/assets/characters/tiers/claude@256.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 200, dpr: 1 }), 'D:/app/assets/characters/tiers/claude@256.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 256 }), 'D:/app/assets/characters/tiers/claude@256.webp');
});

test('need 257–512 → 512 档', () => {
  const file = 'D:/app/assets/characters/mistral.png';
  assert.equal(portraitTierUrl({ file, displayPx: 257 }), 'D:/app/assets/characters/tiers/mistral@512.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 512 }), 'D:/app/assets/characters/tiers/mistral@512.webp');
});

test('need > 512 → 原图（不替换）', () => {
  const file = 'D:/app/assets/characters/deepseek-classic.png';
  assert.equal(portraitTierUrl({ file, displayPx: 513 }), file);
  assert.equal(portraitTierUrl({ file, displayPx: 900 }), file);
  assert.equal(portraitTierUrl({ file, displayPx: 240, dpr: 3 }), file);
});

test('dpr 缺省 / 非法 → 按 1 处理', () => {
  const file = 'D:/app/assets/characters/zcode.png';
  assert.equal(portraitTierUrl({ file, displayPx: 100 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: undefined }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: null }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: 0 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: NaN }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: -2 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  // 对照：dpr = 1 与缺省结果一致
  assert.equal(
    portraitTierUrl({ file, displayPx: 300, dpr: 1 }),
    portraitTierUrl({ file, displayPx: 300 })
  );
});

test('dpr = 1.5 时向上取整（Math.ceil）', () => {
  const file = 'D:/app/assets/characters/zcode.png';
  // 85 * 1.5 = 127.5 → 128
  assert.equal(portraitTierUrl({ file, displayPx: 85, dpr: 1.5 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
  // 86 * 1.5 = 129 → 256
  assert.equal(portraitTierUrl({ file, displayPx: 86, dpr: 1.5 }), 'D:/app/assets/characters/tiers/zcode@256.webp');
  // 100 * 1.5 = 150 → 256
  assert.equal(portraitTierUrl({ file, displayPx: 100, dpr: 1.5 }), 'D:/app/assets/characters/tiers/zcode@256.webp');
  // 341 * 1.5 = 511.5 → 512
  assert.equal(portraitTierUrl({ file, displayPx: 341, dpr: 1.5 }), 'D:/app/assets/characters/tiers/zcode@512.webp');
  // 342 * 1.5 = 513 → 原图
  assert.equal(portraitTierUrl({ file, displayPx: 342, dpr: 1.5 }), file);
  // 18 * 1.5 = 27 → 128（模块树头像）
  assert.equal(portraitTierUrl({ file, displayPx: 18, dpr: 1.5 }), 'D:/app/assets/characters/tiers/zcode@128.webp');
});

test('非内置立绘路径原样返回', () => {
  const cases = [
    'D:/app/assets/other/zcode.png',
    'D:/app/assets/characters-extra/zcode.png',
    'C:\\Users\\me\\Pictures\\my-pet.png',
    'D:/app/assets/characters/sub/dir/zcode.png',
    '/home/me/assets/characters',
    'zcode.png'
  ];
  for (const file of cases) {
    assert.equal(portraitTierUrl({ file, displayPx: 200 }), file, file);
  }
});

test('.gif（及其他非 .png 扩展名）原样返回', () => {
  const gif = 'D:/app/assets/characters/headpat-zcode.gif';
  assert.equal(portraitTierUrl({ file: gif, displayPx: 200 }), gif);
  const webp = 'D:/app/assets/characters/zcode.webp';
  assert.equal(portraitTierUrl({ file: webp, displayPx: 200 }), webp);
  const jpg = 'D:/app/assets/characters/zcode.jpg';
  assert.equal(portraitTierUrl({ file: jpg, displayPx: 200 }), jpg);
});

test('已经位于 tiers/ 目录内的路径原样返回', () => {
  const tiered = 'D:/app/assets/characters/tiers/zcode@128.webp';
  assert.equal(portraitTierUrl({ file: tiered, displayPx: 44 }), tiered);
  const pngInTiers = 'D:/app/assets/characters/tiers/zcode.png';
  assert.equal(portraitTierUrl({ file: pngInTiers, displayPx: 44 }), pngInTiers);
});

test('file:/// URL 输入 → file:/// URL 输出，前缀保留', () => {
  assert.equal(
    portraitTierUrl({ file: 'file:///D:/app/assets/characters/zcode.png', displayPx: 44 }),
    'file:///D:/app/assets/characters/tiers/zcode@128.webp'
  );
  assert.equal(
    portraitTierUrl({ file: 'file:///D:/app/assets/characters/zcode.png', displayPx: 300 }),
    'file:///D:/app/assets/characters/tiers/zcode@512.webp'
  );
  // 大小写不敏感的 scheme 也原样保留
  assert.equal(
    portraitTierUrl({ file: 'FILE:///D:/app/assets/characters/zcode.png', displayPx: 44 }),
    'FILE:///D:/app/assets/characters/tiers/zcode@128.webp'
  );
  // 需要原图时 URL 也原样返回
  assert.equal(
    portraitTierUrl({ file: 'file:///D:/app/assets/characters/zcode.png', displayPx: 900 }),
    'file:///D:/app/assets/characters/zcode.png'
  );
});

test('Windows 反斜杠风格保留；正斜杠风格保留', () => {
  assert.equal(
    portraitTierUrl({ file: 'D:\\app\\assets\\characters\\zcode.png', displayPx: 44 }),
    'D:\\app\\assets\\characters\\tiers\\zcode@128.webp'
  );
  assert.equal(
    portraitTierUrl({ file: 'D:/app/assets/characters/zcode.png', displayPx: 44 }),
    'D:/app/assets/characters/tiers/zcode@128.webp'
  );
  // 相对路径同样可用（格式一致）
  assert.equal(
    portraitTierUrl({ file: 'assets/characters/zcode.png', displayPx: 44 }),
    'assets/characters/tiers/zcode@128.webp'
  );
  // 档位文件名前缀保持原 basename（含连字符）
  assert.equal(
    portraitTierUrl({ file: 'D:/app/assets/characters/deepseek-classic-rest.png', displayPx: 200 }),
    'D:/app/assets/characters/tiers/deepseek-classic-rest@256.webp'
  );
});

test('displayPx 缺失或非正数 → 原图且不抛异常', () => {
  const file = 'D:/app/assets/characters/zcode.png';
  const bad = [undefined, null, 0, -1, -200, NaN, Infinity, -Infinity, '200', {}, [], true];
  for (const displayPx of bad) {
    assert.doesNotThrow(() => portraitTierUrl({ file, displayPx }), `displayPx=${String(displayPx)}`);
    assert.equal(portraitTierUrl({ file, displayPx }), file, `displayPx=${String(displayPx)}`);
  }
  assert.doesNotThrow(() => portraitTierUrl({ file }));
  assert.equal(portraitTierUrl({ file }), file);
});

test('入参整体缺失 / 非法时原样返回且不抛异常', () => {
  assert.doesNotThrow(() => portraitTierUrl());
  assert.equal(portraitTierUrl(), undefined);
  assert.equal(portraitTierUrl(null), undefined);
  assert.equal(portraitTierUrl({}), undefined);
  assert.equal(portraitTierUrl({ file: '', displayPx: 200 }), '');
  assert.equal(portraitTierUrl({ file: 42, displayPx: 200 }), 42);
  assert.equal(portraitTierUrl({ file: null, displayPx: 200 }), null);
  // 文件名恰好是 ".png"（无 basename）→ 原样
  assert.equal(portraitTierUrl({ file: 'D:/app/assets/characters/.png', displayPx: 200 }), 'D:/app/assets/characters/.png');
});

test('customImages 指向的路径原样返回', () => {
  const custom = 'D:\\Users\\me\\Pictures\\my-cat.png';
  assert.equal(portraitTierUrl({ file: custom, displayPx: 200, customImages: [custom] }), custom);
  assert.equal(portraitTierUrl({ file: custom, displayPx: 200, customImages: custom }), custom);
  // customImages 不影响别的路径
  assert.equal(
    portraitTierUrl({ file: 'D:/app/assets/characters/zcode.png', displayPx: 100, customImages: [custom] }),
    'D:/app/assets/characters/tiers/zcode@128.webp'
  );
});

test('pickTier 边界', () => {
  assert.equal(pickTier(1), 128);
  assert.equal(pickTier(128), 128);
  assert.equal(pickTier(129), 256);
  assert.equal(pickTier(256), 256);
  assert.equal(pickTier(257), 512);
  assert.equal(pickTier(512), 512);
  assert.equal(pickTier(513), null);
  assert.equal(pickTier(0), null);
  assert.equal(pickTier(-5), null);
  assert.equal(pickTier(NaN), null);
});
